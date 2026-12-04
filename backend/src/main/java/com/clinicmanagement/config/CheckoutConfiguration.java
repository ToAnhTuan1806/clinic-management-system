package com.clinicmanagement.config;

import java.util.Set;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.env.Environment;
import org.springframework.scheduling.annotation.EnableScheduling;

@Configuration
@EnableScheduling
public class CheckoutConfiguration {
    private final boolean enabled;
    public CheckoutConfiguration(@Value("${clinic.checkout.enabled:false}") boolean enabled, Environment env) {
        this.enabled=enabled;
        if(enabled) {
            Set<String> allowed=Set.of("dev","qa","test","mysql-integration");
            String[] profiles=env.getActiveProfiles();
            if(profiles.length==0 || java.util.Arrays.stream(profiles).anyMatch(p -> !allowed.contains(p)))
                throw new IllegalStateException("Checkout foundation is restricted to explicit development/QA profiles; payment prerequisites are unavailable.");
        }
    }
    public boolean enabled() { return enabled; }
}
