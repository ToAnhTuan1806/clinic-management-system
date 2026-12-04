package com.clinicmanagement;
import com.clinicmanagement.config.CheckoutConfiguration;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;
import static org.assertj.core.api.Assertions.*;
class CheckoutConfigurationTest {
    @Test void enabledCheckoutRequiresExplicitQaProfilesAndRejectsProduction() {
        for(String[] profiles:new String[][]{{},{"prod"},{"production"},{"qa","prod"},{"unknown"}}) {
            var env=new MockEnvironment();env.setActiveProfiles(profiles);
            assertThatThrownBy(() -> new CheckoutConfiguration(true,env)).isInstanceOf(IllegalStateException.class);
            assertThat(new CheckoutConfiguration(false,env).enabled()).isFalse();
        }
        for(String profile:new String[]{"qa","dev","test","mysql-integration"}) {
            var env=new MockEnvironment();env.setActiveProfiles(profile);assertThat(new CheckoutConfiguration(true,env).enabled()).isTrue();
        }
    }
}
