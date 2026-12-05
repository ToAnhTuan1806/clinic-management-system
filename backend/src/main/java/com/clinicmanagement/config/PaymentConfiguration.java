package com.clinicmanagement.config;

import com.clinicmanagement.payment.*;
import java.net.URI;
import java.time.Instant;
import java.util.*;
import org.springframework.context.annotation.*;
import org.springframework.core.env.Environment;
import tools.jackson.databind.ObjectMapper;
import vn.payos.PayOS;
import vn.payos.core.ClientOptions;

@Configuration
public class PaymentConfiguration {
    @Bean PaymentProvider paymentProvider(Environment env,ObjectMapper mapper) {
        String mode=env.getProperty("clinic.payment.provider","DISABLED");
        if(mode.equals("DISABLED")) return new PaymentProvider() {
            public String name(){return "DISABLED";} public String channel(){return "disabled";}
            public void validate(long a,Instant d){throw new Unavailable();}
            public Link create(long c,long a,Instant d){throw new Unavailable();}
            public Link get(long c){throw new Unavailable();} public void cancel(long c){throw new Unavailable();}
            public Transfer verify(byte[] b){throw new Unavailable();}
        };
        if(mode.equals("MOCK")) {
            var allowed=Set.of("dev","qa","test","mysql-integration");
            if(env.getActiveProfiles().length==0 || Arrays.stream(env.getActiveProfiles()).anyMatch(p -> !allowed.contains(p))) throw new IllegalStateException("Mock payment requires explicit DEV/QA profiles.");
            return new MockPaymentProvider(mapper);
        }
        if(!mode.equals("PAYOS") || !env.getProperty("clinic.payment.live-enabled",Boolean.class,false)) throw new IllegalStateException("Live payment requires explicit configuration.");
        String id=required(env,"PAYOS_CLIENT_ID"),api=required(env,"PAYOS_API_KEY"),checksum=required(env,"PAYOS_CHECKSUM_KEY");
        String returnUrl=https(required(env,"clinic.payment.return-url")),cancelUrl=https(required(env,"clinic.payment.cancel-url"));
        var client=new PayOS(ClientOptions.builder().clientId(id).apiKey(api).checksumKey(checksum).timeoutMs(10000).maxRetries(0).logLevel(ClientOptions.LogLevel.NONE).httpClient(PayOSPaymentProvider.transport()).build());
        return new PayOSPaymentProvider(client,PaymentSignatures.hash(id),checksum,returnUrl,cancelUrl,mapper);
    }
    private static String required(Environment env,String key) {
        String value=env.getProperty(key);if(value==null || value.isBlank()) throw new IllegalStateException("Payment configuration is incomplete.");return value;
    }
    private static String https(String value) {
        URI uri=URI.create(value);
        if(!"https".equals(uri.getScheme()) || uri.getHost()==null || uri.getUserInfo()!=null || uri.getFragment()!=null) throw new IllegalStateException("Payment callback URL must use HTTPS.");
        return value;
    }
}
