package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import com.clinicmanagement.config.CheckoutConfiguration;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.service.*;
import java.net.URI;
import java.net.http.*;
import java.time.*;
import java.time.temporal.ChronoUnit;
import java.sql.Timestamp;
import java.util.*;
import java.util.concurrent.atomic.AtomicReference;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.*;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.context.annotation.*;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.util.ReflectionTestUtils;
import tools.jackson.databind.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT,properties={"clinic.checkout.enabled=true","clinic.checkout.expiration.enabled=false"})
@Import(CheckoutHttpFixture.TimeConfiguration.class)
@Timeout(90)
abstract class CheckoutHttpFixture extends TestSecurityProperties {
    static class MutableClock extends Clock {
        final AtomicReference<Instant> time=new AtomicReference<>(Instant.now());
        public ZoneId getZone(){return ZoneOffset.UTC;}
        public Clock withZone(ZoneId z){return this;}
        public Instant instant(){return time.get();}
    }
    @TestConfiguration(proxyBeanMethods=false) static class TimeConfiguration {
        @Bean @Primary MutableClock checkoutClock(){return new MutableClock();}
    }
    @LocalServerPort int port;
    @Autowired protected JdbcTemplate jdbc;
    @Autowired protected ObjectMapper mapper;
    @Autowired protected MutableClock clock;
    @Autowired protected HoldExpirationService expiration;
    @Autowired protected CheckoutConfiguration gate;
    @Autowired UserRepository users;
    @Autowired JwtTokenService tokens;
    protected Instant start;
    @BeforeEach void setup() throws Exception {
        try(var c=jdbc.getDataSource().getConnection()) {if(!c.getMetaData().getDatabaseProductName().equals("H2")) MySqlTestDatabase.requireIsolatedUrl(c.getMetaData().getURL());}
        ReflectionTestUtils.setField(gate,"enabled",true);
        clock.time.set(Instant.now().truncatedTo(ChronoUnit.SECONDS));
        for(String t:List.of("receipt_allocations","refunds","cash_receipts","bills","payment_webhook_events","payment_orders","audit_logs","notifications","prescription_items","prescriptions","medical_records","appointments","medical_services","doctor_schedules","patients","doctors","specialties","users")) jdbc.update("DELETE FROM "+t);
        for(Role role:Role.values()) jdbc.update("INSERT INTO users(id,email,password_hash,full_name,role,status,created_at,updated_at) VALUES(?,?,'synthetic-not-login','Synthetic checkout',?,'ACTIVE',?,?)",uid(role),"checkout-"+role.name().toLowerCase(Locale.ROOT)+"@example.invalid",role.name(),Timestamp.from(clock.instant()),Timestamp.from(clock.instant()));
        jdbc.update("INSERT INTO users(id,email,password_hash,full_name,role,status,created_at,updated_at) VALUES(9200,'checkout-other@example.invalid','synthetic-not-login','Synthetic other','PATIENT','ACTIVE',?,?)",Timestamp.from(clock.instant()),Timestamp.from(clock.instant()));
        for(int i=1;i<=2;i++) jdbc.update("INSERT INTO specialties(id,code,name,is_active,created_at,updated_at) VALUES(?,?,?,TRUE,?,?)",9100+i,"CO_SPEC_"+i,"Synthetic checkout specialty "+i,Timestamp.from(clock.instant()),Timestamp.from(clock.instant()));
        jdbc.update("INSERT INTO doctors(id,user_id,specialty_id,doctor_code,is_active,created_at,updated_at) VALUES(9101,?,9101,'CO_DR',TRUE,?,?)",uid(Role.DOCTOR),Timestamp.from(clock.instant()),Timestamp.from(clock.instant()));
        jdbc.update("INSERT INTO patients(id,user_id,patient_code,full_name,is_active,created_at,updated_at) VALUES(9101,?,'CO_PT','Synthetic patient',TRUE,?,?),(9102,9200,'CO_OTHER','Synthetic other',TRUE,?,?)",uid(Role.PATIENT),Timestamp.from(clock.instant()),Timestamp.from(clock.instant()),Timestamp.from(clock.instant()),Timestamp.from(clock.instant()));
        start=LocalDate.now(AppointmentService.ZONE_VN).plusDays(2).atTime(8,0).atZone(AppointmentService.ZONE_VN).toInstant();
        for(int i=1;i<=2;i++) jdbc.update("INSERT INTO doctor_schedules(id,doctor_id,work_date,start_at_utc,end_at_utc,slot_minutes,status,created_at,updated_at) VALUES(?,9101,?,?,?,30,'ACTIVE',?,?)",9100+i,LocalDate.ofInstant(start,AppointmentService.ZONE_VN),LocalDateTime.ofInstant(start.plusSeconds((i-1)*10800),ZoneOffset.UTC),LocalDateTime.ofInstant(start.plusSeconds(i*10800),ZoneOffset.UTC),Timestamp.from(clock.instant()),Timestamp.from(clock.instant()));
        for(int i=1;i<=2;i++) jdbc.update("INSERT INTO medical_services(id,code,name,specialty_id,price_vnd,deposit_vnd,slot_minutes,is_active,version,created_at,updated_at) VALUES(?,?,?,9101,300000,?,30,TRUE,0,?,?)",9100+i,"CO_SVC_"+i,"Synthetic checkout service "+i,i==1?50000:0,Timestamp.from(clock.instant()),Timestamp.from(clock.instant()));
    }
    @AfterEach void cleanup() {
        ReflectionTestUtils.setField(gate,"enabled",true);
        for(String t:List.of("receipt_allocations","refunds","cash_receipts","bills","payment_webhook_events","payment_orders","audit_logs","notifications","prescription_items","prescriptions","medical_records","appointments","medical_services")) jdbc.update("DELETE FROM "+t);
    }
    protected static long uid(Role role){return 9101+role.ordinal();}
    protected Map<String,Object> request(String key){return new LinkedHashMap<>(Map.of("medicalServiceId","9101","scheduleId","9101","startAt",start.toString(),"requestKey",key,"reason","Synthetic request","expectedPriceVnd","300000","expectedDepositVnd","50000"));}
    protected HttpResponse<String> send(String method,String path,Object body,Role role) throws Exception {return sendAs(method,path,body,role==null?null:uid(role));}
    protected HttpResponse<String> sendAs(String method,String path,Object body,Long userId) throws Exception {
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+path)).header("Content-Type","application/json");
        if(userId!=null) b.header("Authorization","Bearer "+tokens.issue(users.findById(userId).orElseThrow()));
        try(var client=HttpClient.newHttpClient()) {return client.send(b.method(method,body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body))).build(),HttpResponse.BodyHandlers.ofString());}
    }
    protected JsonNode data(HttpResponse<String> r,int status){assertThat(r.statusCode()).as(r.body()).isEqualTo(status);return mapper.readTree(r.body()).path("data");}
    protected void error(HttpResponse<String> r,int status,String code){assertThat(r.statusCode()).as(r.body()).isEqualTo(status);if(code!=null) assertThat(mapper.readTree(r.body()).path("code").asText()).isEqualTo(code);assertThat(r.body()).doesNotContain("@example.invalid","synthetic-not-login","SELECT ");}
    protected Map<String,Object> cancellation(String id,long version,String reason,Role role) throws Exception {
        var preview=data(send("GET","/api/v1/appointments/"+id+"/cancellation-preview",null,role),200);
        return Map.of("reason",reason,"expectedVersion",version,"cancellationType","PATIENT_REQUEST",
                "expectedRefundAmountVnd",preview.path("refundAmountVnd").asText(),"expectedRetainedAmountVnd",preview.path("retainedAmountVnd").asText());
    }
    protected String create(String key) throws Exception {return data(send("POST","/api/v1/appointment-checkouts",request(key),Role.PATIENT),201).path("appointmentId").asText();}
    protected long count(String table){return jdbc.queryForObject("SELECT COUNT(*) FROM "+table,Long.class);}
}
