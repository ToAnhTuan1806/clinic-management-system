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
@Import(CheckoutHttpTestSupport.TimeConfiguration.class)
@Timeout(90)
abstract class CheckoutHttpTestSupport extends TestSecurityProperties {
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
        for(String t:List.of("payment_webhook_events","cash_receipts","payment_orders","audit_logs","notifications","prescription_items","prescriptions","medical_records","appointments","medical_services","doctor_schedules","patients","doctors","specialties","users")) jdbc.update("DELETE FROM "+t);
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
        for(String t:List.of("payment_webhook_events","cash_receipts","payment_orders","audit_logs","notifications","prescription_items","prescriptions","medical_records","appointments","medical_services")) jdbc.update("DELETE FROM "+t);
    }
    protected static long uid(Role role){return 9101+role.ordinal();}
    protected Map<String,Object> request(String key){return new LinkedHashMap<>(Map.of("medicalServiceId","9101","scheduleId","9101","startAt",start.toString(),"requestKey",key,"reason","Synthetic request"));}
    protected HttpResponse<String> send(String method,String path,Object body,Role role) throws Exception {return sendAs(method,path,body,role==null?null:uid(role));}
    protected HttpResponse<String> sendAs(String method,String path,Object body,Long userId) throws Exception {
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+path)).header("Content-Type","application/json");
        if(userId!=null) b.header("Authorization","Bearer "+tokens.issue(users.findById(userId).orElseThrow()));
        try(var client=HttpClient.newHttpClient()) {return client.send(b.method(method,body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body))).build(),HttpResponse.BodyHandlers.ofString());}
    }
    protected JsonNode data(HttpResponse<String> r,int status){assertThat(r.statusCode()).as(r.body()).isEqualTo(status);return mapper.readTree(r.body()).path("data");}
    protected void error(HttpResponse<String> r,int status,String code){assertThat(r.statusCode()).as(r.body()).isEqualTo(status);if(code!=null) assertThat(mapper.readTree(r.body()).path("code").asText()).isEqualTo(code);assertThat(r.body()).doesNotContain("@example.invalid","synthetic-not-login","SELECT ");}
    protected String create(String key) throws Exception {return data(send("POST","/api/v1/appointment-checkouts",request(key),Role.PATIENT),201).path("appointmentId").asText();}
    protected long count(String table){return jdbc.queryForObject("SELECT COUNT(*) FROM "+table,Long.class);}
    @Test void positiveDepositCreatesImmutableTenMinuteSnapshot() throws Exception {
        var r=send("POST","/api/v1/appointment-checkouts",request("co-positive"),Role.PATIENT);var d=data(r,201);
        assertThat(r.headers().firstValue("Location")).contains("/api/v1/appointment-checkouts/"+d.path("appointmentId").asText());
        assertThat(jdbc.queryForObject("SELECT appointment_code FROM appointments WHERE id=?",String.class,d.path("appointmentId").asText())).matches("[A-Z0-9]{32}");
        assertThat(d.path("status").asText()).isEqualTo("AWAITING_PAYMENT");assertThat(d.path("priceVnd").asText()).isEqualTo("300000");
        assertThat(Instant.parse(d.path("holdExpiresAt").asText())).isEqualTo(clock.instant().plusSeconds(600));
        assertThat(Instant.parse(d.path("endAt").asText())).isEqualTo(start.plusSeconds(1800));
        jdbc.update("UPDATE medical_services SET price_vnd=400000,name='Changed',is_active=FALSE,version=version+1 WHERE id=9101");
        var replay=data(send("POST","/api/v1/appointment-checkouts",request("co-positive"),Role.PATIENT),200);
        assertThat(replay.path("priceVnd").asText()).isEqualTo("300000");assertThat(replay.path("serviceName").asText()).isEqualTo(d.path("serviceName").asText());
        assertThat(count("appointments")).isOne();assertThat(count("audit_logs")).isOne();assertThat(count("notifications")).isEqualTo(2);
        var changed=request("co-positive");changed.put("medicalServiceId","9102");error(send("POST","/api/v1/appointment-checkouts",changed,Role.PATIENT),409,"IDEMPOTENCY_CONFLICT");
    }
    @Test void zeroDepositIsPendingWithoutHold() throws Exception {
        var r=request("co-zero");r.put("medicalServiceId","9102");var d=data(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),201);
        assertThat(d.path("status").asText()).isEqualTo("PENDING");assertThat(d.path("holdExpiresAt").isNull()).isTrue();
        data(send("POST","/api/v1/appointments/"+d.path("appointmentId").asText()+"/confirmation",Map.of("expectedVersion",0),Role.RECEPTIONIST),200);
    }
    @Test void exactExpiryBoundaryAndReplayCannotReviveOrExtend() throws Exception {
        String id=create("co-expiry");Instant deadline=clock.instant().plusSeconds(600);
        clock.time.set(deadline.minusNanos(1));assertThat(expiration.expire(Long.valueOf(id))).isFalse();
        clock.time.set(deadline);assertThat(expiration.expire(Long.valueOf(id))).isTrue();assertThat(expiration.expire(Long.valueOf(id))).isFalse();
        var d=data(send("POST","/api/v1/appointment-checkouts",request("co-expiry"),Role.PATIENT),200);
        assertThat(d.path("status").asText()).isEqualTo("CANCELLED");assertThat(d.path("holdExpiresAt").asText()).isEqualTo(deadline.toString());
        assertThat(jdbc.queryForObject("SELECT cancellation_reason FROM appointments WHERE id=?",String.class,id)).isEqualTo("PAYMENT_HOLD_EXPIRED");
        assertThat(jdbc.queryForObject("SELECT version FROM appointments WHERE id=?",Long.class,id)).isEqualTo(1);
        data(send("POST","/api/v1/appointment-checkouts",request("co-new"),Role.PATIENT),201);assertThat(count("appointments")).isEqualTo(2);
    }
    @Test void competingCheckoutReclaimsExpiredHoldWithoutScheduler() throws Exception {
        String old=create("co-old");clock.time.set(clock.instant().plusSeconds(600));
        data(sendAs("POST","/api/v1/appointment-checkouts",request("co-other"),9200L),201);
        assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,old)).isEqualTo("CANCELLED");
        assertThat(count("appointments")).isEqualTo(2);
    }
    @Test void financialOwnerDoesNotFollowPatientRelink() throws Exception {
        String id=create("co-owner");jdbc.update("UPDATE patients SET user_id=NULL WHERE id=9102");jdbc.update("UPDATE patients SET user_id=9200 WHERE id=9101");
        data(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.PATIENT),200);
        data(send("POST","/api/v1/appointment-checkouts",request("co-owner"),Role.PATIENT),200);
        error(sendAs("GET","/api/v1/appointment-checkouts/"+id,null,9200L),404,"RESOURCE_NOT_FOUND");
        error(sendAs("POST","/api/v1/appointments/"+id+"/cancellation",Map.of("reason","Synthetic cancel","expectedVersion",0),9200L),404,"RESOURCE_NOT_FOUND");
        error(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.DOCTOR),403,"ACCESS_DENIED");
        var doctor=data(send("GET","/api/v1/appointments/"+id,null,Role.DOCTOR),200);
        assertThat(doctor.has("priceVnd")).isFalse();assertThat(doctor.has("financialOwnerUserId")).isFalse();assertThat(doctor.has("holdExpiresAt")).isFalse();
    }
    @Test void walkInHasNoFabricatedOwner() throws Exception {
        jdbc.update("UPDATE patients SET user_id=NULL WHERE id=9101");var r=request("co-walkin");r.put("patientId","9101");
        String id=data(send("POST","/api/v1/appointment-checkouts",r,Role.RECEPTIONIST),201).path("appointmentId").asText();
        assertThat(jdbc.queryForObject("SELECT financial_owner_user_id FROM appointments WHERE id=?",Long.class,id)).isNull();
        error(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.PATIENT),404,"RESOURCE_NOT_FOUND");
        data(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.ADMIN),200);
    }
    @Test void rbacAndPatientIdValidation() throws Exception {
        for(Role role:List.of(Role.ADMIN,Role.DOCTOR)) error(send("POST","/api/v1/appointment-checkouts",request("co-rbac"),role),403,"ACCESS_DENIED");
        error(send("POST","/api/v1/appointment-checkouts",request("co-anon"),null),401,"AUTHENTICATION_REQUIRED");
        var r=request("co-scope");r.put("patientId","9102");error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),403,"ACCESS_DENIED");
        error(send("POST","/api/v1/appointment-checkouts",request("co-missing"),Role.RECEPTIONIST),400,"VALIDATION_FAILED");
        r.put("patientId","999999");error(send("POST","/api/v1/appointment-checkouts",r,Role.RECEPTIONIST),404,"RESOURCE_NOT_FOUND");
    }
    @ParameterizedTest @ValueSource(strings={"doctorId","endAt","priceVnd","depositVnd","paymentStatus","appointmentStatus","holdExpiresAt","financialOwnerUserId"})
    void clientCannotChooseFinancialOrDerivedFields(String field) throws Exception {var r=request("co-inject");r.put(field,"1");error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),400,null);assertThat(count("appointments")).isZero();}
    @Test void serviceSpecialtyDoctorAndDurationValidation() throws Exception {
        jdbc.update("UPDATE medical_services SET is_active=FALSE WHERE id=9101");error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"MEDICAL_SERVICE_INACTIVE");
        jdbc.update("UPDATE medical_services SET is_active=TRUE,specialty_id=9102 WHERE id=9101");error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"SERVICE_SPECIALTY_MISMATCH");
        jdbc.update("UPDATE medical_services SET specialty_id=9101,slot_minutes=15 WHERE id=9101");error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"SERVICE_DURATION_MISMATCH");
        jdbc.update("UPDATE medical_services SET slot_minutes=30 WHERE id=9101");jdbc.update("UPDATE specialties SET is_active=FALSE WHERE id=9101");error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"SPECIALTY_INACTIVE");
        jdbc.update("UPDATE specialties SET is_active=TRUE WHERE id=9101");jdbc.update("UPDATE doctors SET is_active=FALSE WHERE id=9101");error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"DOCTOR_INACTIVE");
        jdbc.update("UPDATE doctors SET is_active=TRUE WHERE id=9101");jdbc.update("UPDATE patients SET is_active=FALSE WHERE id=9101");error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"PATIENT_INACTIVE");
        jdbc.update("UPDATE patients SET is_active=TRUE WHERE id=9101");jdbc.update("UPDATE users SET status='DISABLED' WHERE id=?",uid(Role.DOCTOR));error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"USER_NOT_ACTIVE");
        jdbc.update("UPDATE users SET status='ACTIVE' WHERE id=?",uid(Role.DOCTOR));jdbc.update("UPDATE doctor_schedules SET status='BLOCKED' WHERE id=9101");error(send("POST","/api/v1/appointment-checkouts",request("co-invalid"),Role.PATIENT),409,"SCHEDULE_BLOCKED");
    }
    @Test void sixtyMinuteServiceAndBigintSnapshotRemainExact() throws Exception {
        jdbc.update("UPDATE medical_services SET price_vnd=9223372036854775807,deposit_vnd=9223372036854775807,slot_minutes=60 WHERE id=9101");
        jdbc.update("UPDATE doctor_schedules SET slot_minutes=60 WHERE id=9101");
        var d=data(send("POST","/api/v1/appointment-checkouts",request("co-bigint"),Role.PATIENT),201);
        assertThat(d.path("priceVnd").asText()).isEqualTo("9223372036854775807");assertThat(d.path("depositVnd").asText()).isEqualTo("9223372036854775807");
        assertThat(Instant.parse(d.path("endAt").asText())).isEqualTo(start.plusSeconds(3600));
    }
    @Test void scheduleGridFutureAndHoldMinimum() throws Exception {
        for(Instant at:List.of(start.plusNanos(1),start.plusSeconds(1),start.minusSeconds(1800),start.plusSeconds(10800))) {var r=request("co-grid");r.put("startAt",at.toString());error(send("POST","/api/v1/appointment-checkouts",r,Role.PATIENT),400,"VALIDATION_FAILED");}
        clock.time.set(start.minusSeconds(599));error(send("POST","/api/v1/appointment-checkouts",request("co-close"),Role.PATIENT),409,"PAYMENT_HOLD_TOO_CLOSE");
        clock.time.set(start.minusSeconds(600));data(send("POST","/api/v1/appointment-checkouts",request("co-exact"),Role.PATIENT),201);
    }
    @Test void awaitingPaymentCannotUseReceptionOrClinicalTransitionsButCanCancel() throws Exception {
        String id=create("co-lifecycle");
        for(String action:List.of("confirmation","check-in","no-show")) error(send("POST","/api/v1/appointments/"+id+"/"+action,Map.of("expectedVersion",0),Role.RECEPTIONIST),409,"PAYMENT_REQUIRED");
        error(send("PATCH","/api/v1/appointments/"+id+"/slot",Map.of("scheduleId","9101","startAt",start.plusSeconds(1800).toString(),"expectedVersion",0),Role.PATIENT),409,"PAYMENT_REQUIRED");
        error(send("POST","/api/v1/medical-records",Map.of("appointmentId",id),Role.DOCTOR),409,"INVALID_STATE_TRANSITION");
        data(send("POST","/api/v1/appointments/"+id+"/cancellation",Map.of("reason","Synthetic cancel","expectedVersion",0),Role.PATIENT),200);
        assertThat(data(send("POST","/api/v1/appointment-checkouts",request("co-lifecycle"),Role.PATIENT),200).path("status").asText()).isEqualTo("CANCELLED");
    }
    @Test void guardsIncludeUnreleasedHoldAndGateDoesNotStopExpiry() throws Exception {
        String id=create("co-guards");
        error(send("PATCH","/api/v1/doctors/9101",Map.of("isActive",false),Role.ADMIN),409,"DOCTOR_HAS_ACTIVE_APPOINTMENTS");
        error(send("PATCH","/api/v1/doctor-schedules/9101",Map.of("status","BLOCKED"),Role.ADMIN),409,"SCHEDULE_HAS_APPOINTMENTS");
        error(send("PATCH","/api/v1/patients/9101",Map.of("isActive",false),Role.RECEPTIONIST),409,"APPOINTMENT_CONFLICT");
        ReflectionTestUtils.setField(gate,"enabled",false);clock.time.set(clock.instant().plusSeconds(600));
        assertThat(expiration.expire(Long.valueOf(id))).isTrue();
        error(send("POST","/api/v1/appointment-checkouts",request("co-disabled"),Role.PATIENT),503,"CHECKOUT_NOT_AVAILABLE");
    }
    @Test void disabledCheckoutStillLetsLegacyBookingReclaimAnExpiredHold() throws Exception {
        String old=create("co-disable-reclaim");clock.time.set(clock.instant().plusSeconds(600));ReflectionTestUtils.setField(gate,"enabled",false);
        var legacy=Map.of("scheduleId","9101","startAt",start.toString(),"requestKey","co-disabled-legacy");
        data(sendAs("POST","/api/v1/appointments",legacy,9200L),201);
        assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,old)).isEqualTo("CANCELLED");
    }
    @Test void getRestoresExpiredCheckoutEvenWhenNewCheckoutIsDisabled() throws Exception {
        String id=create("co-get-expired");Instant deadline=clock.instant().plusSeconds(600);
        clock.time.set(deadline);ReflectionTestUtils.setField(gate,"enabled",false);
        var d=data(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.PATIENT),200);
        assertThat(d.path("status").asText()).isEqualTo("CANCELLED");assertThat(d.path("version").asLong()).isEqualTo(1);
        clock.time.set(deadline.plusSeconds(60));d=data(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.PATIENT),200);
        assertThat(d.path("serverNow").asText()).isEqualTo(clock.instant().toString());assertThat(d.path("holdExpiresAt").asText()).isEqualTo(deadline.toString());
        assertThat(d.path("version").asLong()).isEqualTo(1);
    }
    @Test void receptionistCheckoutBelongsFinanciallyToTheLinkedPatient() throws Exception {
        var r=request("co-staff-owner");r.put("patientId","9101");
        String id=data(send("POST","/api/v1/appointment-checkouts",r,Role.RECEPTIONIST),201).path("appointmentId").asText();
        assertThat(jdbc.queryForObject("SELECT financial_owner_user_id FROM appointments WHERE id=?",Long.class,id)).isEqualTo(uid(Role.PATIENT));
        data(send("GET","/api/v1/appointment-checkouts/"+id,null,Role.PATIENT),200);
        error(sendAs("GET","/api/v1/appointment-checkouts/"+id,null,9200L),404,"RESOURCE_NOT_FOUND");
    }
    @Test void availabilityDoesNotAdvertiseAnUnreleasedExpiredHold() throws Exception {
        create("co-slots");clock.time.set(clock.instant().plusSeconds(600));
        var slots=data(send("GET","/api/v1/doctors/9101/schedule-slots?date="+LocalDate.ofInstant(start,AppointmentService.ZONE_VN),null,Role.PATIENT),200);
        for(var slot:slots) assertThat(Instant.parse(slot.path("startAt").asText())).isNotEqualTo(start);
        data(sendAs("POST","/api/v1/appointment-checkouts",request("co-slots-next"),9200L),201);
    }
    @Test void legacyGatePreservesAuthorizedReplayAndDisabledBooking() throws Exception {
        var legacy=new LinkedHashMap<String,Object>(Map.of("scheduleId","9101","startAt",start.toString(),"requestKey","co-legacy","reason","Synthetic legacy"));
        error(send("POST","/api/v1/appointments",legacy,Role.PATIENT),409,"BOOKING_FLOW_CHANGED");
        ReflectionTestUtils.setField(gate,"enabled",false);var created=data(send("POST","/api/v1/appointments",legacy,Role.PATIENT),201);
        error(send("GET","/api/v1/appointment-checkouts/"+created.path("id").asText(),null,Role.PATIENT),404,"RESOURCE_NOT_FOUND");
        ReflectionTestUtils.setField(gate,"enabled",true);assertThat(data(send("POST","/api/v1/appointments",legacy,Role.PATIENT),200).path("id").asText()).isEqualTo(created.path("id").asText());
        legacy.put("reason","Changed");error(send("POST","/api/v1/appointments",legacy,Role.PATIENT),409,"IDEMPOTENCY_CONFLICT");
    }
}
