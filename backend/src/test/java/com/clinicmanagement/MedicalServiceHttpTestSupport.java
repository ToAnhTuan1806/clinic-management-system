package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.service.JwtTokenService;
import java.net.URI;
import java.net.http.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.jdbc.core.JdbcTemplate;
import tools.jackson.databind.*;

@SpringBootTest(webEnvironment=SpringBootTest.WebEnvironment.RANDOM_PORT)
@Timeout(90)
abstract class MedicalServiceHttpTestSupport extends TestSecurityProperties {
    @LocalServerPort int port;
    @Autowired protected JdbcTemplate jdbc;
    @Autowired protected ObjectMapper mapper;
    @Autowired UserRepository users;
    @Autowired JwtTokenService tokens;
    @BeforeEach void setup() {
        jdbc.update("DELETE FROM medical_services");
        for (int i=1;i<=2;i++) jdbc.update("INSERT INTO specialties(id,code,name,is_active,created_at,updated_at) VALUES(?,?,?,TRUE,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)", 9900+i,"MS_SPEC_"+i,"Synthetic MS specialty "+i);
        for (Role role:Role.values()) jdbc.update("INSERT INTO users(id,email,password_hash,full_name,role,status,created_at,updated_at) VALUES(?,?,?,? ,?,'ACTIVE',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",9901+role.ordinal(),"ms-"+role.name().toLowerCase(Locale.ROOT)+"@example.invalid","synthetic-not-login","Synthetic catalog user",role.name());
    }
    @AfterEach void cleanup() {
        jdbc.update("DELETE FROM medical_services");
        jdbc.update("DELETE FROM doctors WHERE id=9920");
        jdbc.update("DELETE FROM specialties WHERE id IN (9901,9902)");
        jdbc.update("DELETE FROM users WHERE id BETWEEN 9901 AND 9904");
    }
    protected Map<String,Object> draft(String code) {
        return new LinkedHashMap<>(Map.of("code",code,"name","Synthetic service","specialtyId","9901","priceVnd","300000","depositVnd","50000","slotMinutes",30,"isActive",true));
    }
    protected HttpResponse<String> send(String method,String path,Object body,Role role) throws Exception {
        var b=HttpRequest.newBuilder(URI.create("http://127.0.0.1:"+port+path)).header("Content-Type","application/json");
        if(role!=null) b.header("Authorization","Bearer "+tokens.issue(users.findById(9901L+role.ordinal()).orElseThrow()));
        try(var client=HttpClient.newHttpClient()) {
            return client.send(b.method(method,body==null?HttpRequest.BodyPublishers.noBody():HttpRequest.BodyPublishers.ofString(mapper.writeValueAsString(body))).build(),HttpResponse.BodyHandlers.ofString());
        }
    }
    protected JsonNode data(HttpResponse<String> r,int status) { assertThat(r.statusCode()).as(r.body()).isEqualTo(status);return mapper.readTree(r.body()).path("data"); }
    protected void error(HttpResponse<String> r,int status,String code) {
        assertThat(r.statusCode()).as(r.body()).isEqualTo(status);
        if(code!=null) assertThat(mapper.readTree(r.body()).path("code").asText()).isEqualTo(code);
        assertThat(r.body()).doesNotContain("synthetic-not-login","@example.invalid","SQL");
    }
    protected String create(String code) throws Exception {return data(send("POST","/api/v1/medical-services",draft(code),Role.ADMIN),201).path("id").asText();}
    @Test void createNormalizeAndDuplicate() throws Exception {
        var r=send("POST","/api/v1/medical-services",draft("  ms_one  "),Role.ADMIN);
        var d=data(r,201); assertThat(d.path("code").asText()).isEqualTo("MS_ONE");
        assertThat(d.path("priceVnd").isString()).isTrue();assertThat(d.path("version").asLong()).isZero();
        assertThat(r.headers().firstValue("Location")).contains("/api/v1/medical-services/"+d.path("id").asText());
        error(send("POST","/api/v1/medical-services",draft("MS_ONE"),Role.ADMIN),409,"MEDICAL_SERVICE_CODE_EXISTS");
        create("MS_TWO");
    }
    @ParameterizedTest @ValueSource(strings={"-1","1.0","1e3","01","+1"," 1","9223372036854775808","999999999999999999999999999999999999",""})
    void invalidMoneyStrings(String amount) throws Exception {
        var r=draft("MS_MONEY");r.put("priceVnd",amount);error(send("POST","/api/v1/medical-services",r,Role.ADMIN),400,null);
    }
    @Test void jsonMoneyTypesAndBigintBoundary() throws Exception {
        for(Object value:List.of(10,1.5,true,List.of("1"))) {var r=draft("MS_TYPE");r.put("priceVnd",value);error(send("POST","/api/v1/medical-services",r,Role.ADMIN),400,null);}
        var r=draft("MS_MAX");r.put("priceVnd","9223372036854775807");data(send("POST","/api/v1/medical-services",r,Role.ADMIN),201);
        r=draft("MS_ZERO");r.put("priceVnd","0");r.put("depositVnd","0");data(send("POST","/api/v1/medical-services",r,Role.ADMIN),201);
    }
    @Test void mergedPatchVersionAndNoop() throws Exception {
        String id=create("MS_PATCH"), path="/api/v1/medical-services/"+id;
        error(send("PATCH",path,Map.of("priceVnd","100","expectedVersion",0),Role.ADMIN),400,"VALIDATION_FAILED");
        data(send("PATCH",path,Map.of("name","Synthetic service","expectedVersion",0),Role.ADMIN),200);
        assertThat(data(send("GET",path,null,Role.ADMIN),200).path("version").asLong()).isZero();
        assertThat(data(send("PATCH",path,Map.of("priceVnd","400000","expectedVersion",0),Role.ADMIN),200).path("version").asLong()).isEqualTo(1);
        error(send("PATCH",path,Map.of("priceVnd","400000","expectedVersion",0),Role.ADMIN),409,"VERSION_CONFLICT");
        for(var request:List.of(Map.of("expectedVersion",1),Map.of("name","x"),Map.of("name","x","expectedVersion",-1))) error(send("PATCH",path,request,Role.ADMIN),400,null);
    }
    @Test void codeNameSlotAndUnknownFieldValidation() throws Exception {
        for(var field:Map.of("code","bad code","name","   ","slotMinutes",20,"specialtyId","9223372036854775808","extra","x").entrySet()) {var r=draft("MS_INVALID");r.put(field.getKey(),field.getValue());error(send("POST","/api/v1/medical-services",r,Role.ADMIN),400,null);}
        for(int slot:List.of(15,30,60)) {var r=draft("MS_SLOT_"+slot);r.put("slotMinutes",slot);data(send("POST","/api/v1/medical-services",r,Role.ADMIN),201);}
    }
    @Test void specialtyStateAndProtection() throws Exception {
        String id=create("MS_GUARD");
        error(send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN),409,"SPECIALTY_HAS_ACTIVE_SERVICES");
        data(send("PATCH","/api/v1/medical-services/"+id,Map.of("isActive",false,"expectedVersion",0),Role.ADMIN),200);
        data(send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN),200);
        error(send("PATCH","/api/v1/medical-services/"+id,Map.of("isActive",true,"expectedVersion",1),Role.ADMIN),409,"SPECIALTY_INACTIVE");
        var r=draft("MS_DISABLED");error(send("POST","/api/v1/medical-services",r,Role.ADMIN),409,"SPECIALTY_INACTIVE");
        r.put("isActive",false);data(send("POST","/api/v1/medical-services",r,Role.ADMIN),201);
        r.put("specialtyId","999999");error(send("POST","/api/v1/medical-services",r,Role.ADMIN),404,"RESOURCE_NOT_FOUND");
    }
    @Test void doctorGuardRetainsPriorityOverServiceGuard() throws Exception {
        create("MS_PRIORITY");
        jdbc.update("INSERT INTO doctors(id,user_id,specialty_id,doctor_code,is_active,created_at,updated_at) VALUES(9920,?,9901,'MS_PRIORITY_DR',TRUE,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP)",9901+Role.DOCTOR.ordinal());
        error(send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN),409,"SPECIALTY_HAS_ACTIVE_DOCTORS");
        jdbc.update("UPDATE doctors SET is_active=FALSE WHERE id=9920");
        error(send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN),409,"SPECIALTY_HAS_ACTIVE_SERVICES");
    }
    @Test void nullPatchValuesPreserveDataAndReassignmentWorks() throws Exception {
        String id=create("MS_NULL");var r=new LinkedHashMap<String,Object>();r.put("expectedVersion",0);r.put("priceVnd",null);r.put("name","Renamed");
        var d=data(send("PATCH","/api/v1/medical-services/"+id,r,Role.ADMIN),200);assertThat(d.path("priceVnd").asText()).isEqualTo("300000");
        d=data(send("PATCH","/api/v1/medical-services/"+id,Map.of("specialtyId","9902","expectedVersion",1),Role.ADMIN),200);
        assertThat(d.path("specialtyId").asText()).isEqualTo("9902");
        data(send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN),200);
    }
    @Test void rolesVisibilitySearchAndStablePages() throws Exception {
        String a=create("MS_A"), b=create("MS_B");
        data(send("PATCH","/api/v1/medical-services/"+b,Map.of("isActive",false,"expectedVersion",0),Role.ADMIN),200);
        for(Role role:Role.values()) {
            var list=data(send("GET","/api/v1/medical-services?specialtyId=9901",null,role),200);
            boolean restricted=role==Role.PATIENT || role==Role.DOCTOR;
            assertThat(list.path("totalElements").asLong()).isEqualTo(restricted?1:2);
            if(restricted) {error(send("GET","/api/v1/medical-services?isActive=false",null,role),403,"ACCESS_DENIED");error(send("GET","/api/v1/medical-services/"+b,null,role),404,"RESOURCE_NOT_FOUND");}
            if(role!=Role.ADMIN) {error(send("POST","/api/v1/medical-services",draft("MS_FORBIDDEN"),role),403,"ACCESS_DENIED");error(send("PATCH","/api/v1/medical-services/"+a,Map.of("isActive",false,"expectedVersion",0),role),403,"ACCESS_DENIED");}
        }
        assertThat(data(send("GET","/api/v1/medical-services?q=ms_&size=1&page=1",null,Role.ADMIN),200).path("items").get(0).path("code").asText()).isEqualTo("MS_B");
        assertThat(data(send("GET","/api/v1/medical-services?q=nonexistent",null,Role.ADMIN),200).path("items").size()).isZero();
        for(String q:List.of("size=101","page=-1","specialtyId=-1","q="+"a".repeat(121))) error(send("GET","/api/v1/medical-services?"+q,null,Role.ADMIN),400,null);
        error(send("GET","/api/v1/medical-services",null,null),401,"AUTHENTICATION_REQUIRED");
        error(send("DELETE","/api/v1/medical-services/"+a,null,Role.ADMIN),403,"ACCESS_DENIED");
    }
}
