package com.clinicmanagement;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.boot.test.context.SpringBootTest;
@ActiveProfiles("test")
@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={"clinic.checkout.enabled=true","clinic.checkout.expiration.enabled=false","spring.datasource.hikari.maximum-pool-size=2","spring.datasource.hikari.connection-timeout=1500"})
class CheckoutHttpTest extends CheckoutHttpTestSupport { }
