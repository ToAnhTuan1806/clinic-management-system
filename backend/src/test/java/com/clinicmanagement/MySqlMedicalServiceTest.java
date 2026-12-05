package com.clinicmanagement;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.ValueSource;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.aop.framework.Advised;
import org.aopalliance.intercept.MethodInterceptor;
import com.clinicmanagement.repository.SpecialtyRepository;
import com.clinicmanagement.repository.MedicalServiceRepository;
import com.clinicmanagement.entity.Role;
import java.net.http.HttpResponse;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.*;
import static org.assertj.core.api.Assertions.assertThat;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;
@Tag("mysql")
@ActiveProfiles("mysql-integration")
class MySqlMedicalServiceTest extends MedicalServiceHttpTestSupport {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r) { MySqlTestDatabase.properties(r); }
    @Autowired SpecialtyRepository specialties;
    @Autowired MedicalServiceRepository services;
    private List<HttpResponse<String>> ordered(Callable<HttpResponse<String>> first, Callable<HttpResponse<String>> second) throws Exception {
        return ordered(first,second,9901L);
    }
    private List<HttpResponse<String>> ordered(Callable<HttpResponse<String>> first, Callable<HttpResponse<String>> second,long parentId) throws Exception {
        var locked=new CountDownLatch(1);var waiting=new CountDownLatch(1);var release=new CountDownLatch(1);
        var owner=new AtomicReference<Thread>();var calls=new AtomicInteger();
        MethodInterceptor gate=invocation -> {
            if(!invocation.getMethod().getName().equals("findLocked") || !Objects.equals(invocation.getArguments()[0],parentId)) return invocation.proceed();
            if(calls.incrementAndGet()==1) {
                owner.set(Thread.currentThread());Object result=invocation.proceed();locked.countDown();
                assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();return result;
            }
            if(Thread.currentThread()!=owner.get()) waiting.countDown();
            return invocation.proceed();
        };
        var proxy=(Advised)specialties;proxy.addAdvice(0,gate);
        try(var pool=Executors.newFixedThreadPool(2)) {
            try {var a=pool.submit(first);assertThat(locked.await(20,TimeUnit.SECONDS)).isTrue();
                var b=pool.submit(second);assertThat(waiting.await(20,TimeUnit.SECONDS)).isTrue();release.countDown();
                return List.of(a.get(40,TimeUnit.SECONDS),b.get(40,TimeUnit.SECONDS));
            } finally {release.countDown();pool.shutdownNow();}
        } finally {proxy.removeAdvice(gate);}
    }
    @Test void sameVersionWritersHaveExactlyOneWinner() throws Exception {
        String id=create("MS_RACE_VERSION");
        var result=ordered(() -> send("PATCH","/api/v1/medical-services/"+id,Map.of("name","First","expectedVersion",0),Role.ADMIN),
                () -> send("PATCH","/api/v1/medical-services/"+id,Map.of("name","Second","expectedVersion",0),Role.ADMIN));
        data(result.getFirst(),200);error(result.getLast(),409,"VERSION_CONFLICT");
        assertThat(data(send("GET","/api/v1/medical-services/"+id,null,Role.ADMIN),200).path("name").asText()).isEqualTo("First");
    }
    @Test void duplicateCodeRaceUsesDatabaseUniqueConstraint() throws Exception {
        var barrier=new CyclicBarrier(2);
        MethodInterceptor gate=invocation -> {if(invocation.getMethod().getName().equals("saveAndFlush")) barrier.await(20,TimeUnit.SECONDS);return invocation.proceed();};
        var proxy=(Advised)services;proxy.addAdvice(0,gate);
        try(var pool=Executors.newFixedThreadPool(2)) {
            var a=pool.submit(() -> send("POST","/api/v1/medical-services",draft("MS_RACE_CODE"),Role.ADMIN));
            var b=pool.submit(() -> {var r=draft("MS_RACE_CODE");r.put("specialtyId","9902");return send("POST","/api/v1/medical-services",r,Role.ADMIN);});
            var results=List.of(a.get(40,TimeUnit.SECONDS),b.get(40,TimeUnit.SECONDS));
            assertThat(results.stream().map(HttpResponse::statusCode)).containsExactlyInAnyOrder(201,409);
            for(var r:results) if(r.statusCode()==409) error(r,409,"MEDICAL_SERVICE_CODE_EXISTS");
        } finally {proxy.removeAdvice(gate);}
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void createAndSpecialtyDeactivationBothOrders(boolean createFirst) throws Exception {
        Callable<HttpResponse<String>> create=() -> send("POST","/api/v1/medical-services",draft("MS_RACE_CREATE"),Role.ADMIN);
        Callable<HttpResponse<String>> disable=() -> send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN);
        var result=createFirst?ordered(create,disable):ordered(disable,create);
        data(result.getFirst(),createFirst?201:200);error(result.getLast(),409,createFirst?"SPECIALTY_HAS_ACTIVE_SERVICES":"SPECIALTY_INACTIVE");
        invariant();
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void activationAndSpecialtyDeactivationBothOrders(boolean activateFirst) throws Exception {
        String id=create("MS_RACE_ACTIVE");data(send("PATCH","/api/v1/medical-services/"+id,Map.of("isActive",false,"expectedVersion",0),Role.ADMIN),200);
        Callable<HttpResponse<String>> activate=() -> send("PATCH","/api/v1/medical-services/"+id,Map.of("isActive",true,"expectedVersion",1),Role.ADMIN);
        Callable<HttpResponse<String>> disable=() -> send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN);
        var result=activateFirst?ordered(activate,disable):ordered(disable,activate);
        data(result.getFirst(),200);error(result.getLast(),409,activateFirst?"SPECIALTY_HAS_ACTIVE_SERVICES":"SPECIALTY_INACTIVE");invariant();
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void reassignmentAndTargetDeactivationBothOrders(boolean moveFirst) throws Exception {
        String id=create("MS_RACE_MOVE");
        Callable<HttpResponse<String>> move=() -> send("PATCH","/api/v1/medical-services/"+id,Map.of("specialtyId","9902","expectedVersion",0),Role.ADMIN);
        Callable<HttpResponse<String>> disable=() -> send("PATCH","/api/v1/specialties/9902",Map.of("isActive",false),Role.ADMIN);
        var result=moveFirst?ordered(move,disable,9902L):ordered(disable,move,9902L);
        data(result.getFirst(),200);error(result.getLast(),409,moveFirst?"SPECIALTY_HAS_ACTIVE_SERVICES":"SPECIALTY_INACTIVE");invariant();
    }
    @ParameterizedTest @ValueSource(booleans={true,false})
    void reassignmentAwayAndSourceDeactivationBothOrders(boolean moveFirst) throws Exception {
        String id=create("MS_RACE_AWAY");
        Callable<HttpResponse<String>> move=() -> send("PATCH","/api/v1/medical-services/"+id,Map.of("specialtyId","9902","expectedVersion",0),Role.ADMIN);
        Callable<HttpResponse<String>> disable=() -> send("PATCH","/api/v1/specialties/9901",Map.of("isActive",false),Role.ADMIN);
        var result=moveFirst?ordered(move,disable):ordered(disable,move);
        if(moveFirst) data(result.getFirst(),200); else error(result.getFirst(),409,"SPECIALTY_HAS_ACTIVE_SERVICES");
        data(result.getLast(),200);invariant();
    }
    private void invariant() {
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM medical_services m JOIN specialties s ON s.id=m.specialty_id WHERE m.is_active=TRUE AND s.is_active=FALSE",Long.class)).isZero();
    }
    @Test void mysqlSchemaChecksForeignKeysAndUnique() throws Exception {
        String id=create("MS_CONSTRAINT");
        for(String assignment:List.of("code='bad code'","code='MS_BAD '","name=' '","price_vnd=-1","deposit_vnd=-1","deposit_vnd=300001","slot_minutes=20","is_active=2","version=-1"))
            AuditLogSchemaTest.reject(() -> jdbc.update("UPDATE medical_services SET "+assignment+" WHERE id="+id),3819);
        AuditLogSchemaTest.reject(() -> jdbc.update("UPDATE medical_services SET specialty_id=999999 WHERE id="+id),1452);
        create("MS_SECOND");AuditLogSchemaTest.reject(() -> jdbc.update("UPDATE medical_services SET code='MS_CONSTRAINT' WHERE code='MS_SECOND'"),1062);
        AuditLogSchemaTest.reject(() -> jdbc.update("DELETE FROM specialties WHERE id=9901"),1451);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='medical_services'",Long.class)).isEqualTo(11);
        assertThat(jdbc.queryForObject("SELECT collation_name FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='medical_services' AND column_name='code'",String.class)).isEqualTo("ascii_bin");
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='medical_services' AND is_nullable='YES'",Long.class)).isZero();
        assertThat(jdbc.queryForList("SELECT data_type FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='medical_services' AND column_name IN ('price_vnd','deposit_vnd')",String.class)).containsExactly("bigint","bigint");
        assertThat(jdbc.queryForList("SELECT datetime_precision FROM information_schema.columns WHERE table_schema=DATABASE() AND table_name='medical_services' AND column_name IN ('created_at','updated_at')",Integer.class)).containsExactly(6,6);
        jdbc.update("INSERT INTO medical_services(code,name,specialty_id,price_vnd,deposit_vnd,slot_minutes,created_at,updated_at) VALUES('MS_DEFAULT','Synthetic defaults',9901,0,0,15,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))");
        assertThat(jdbc.queryForObject("SELECT is_active FROM medical_services WHERE code='MS_DEFAULT'",Boolean.class)).isTrue();
        assertThat(jdbc.queryForObject("SELECT version FROM medical_services WHERE code='MS_DEFAULT'",Long.class)).isZero();

    }
}

