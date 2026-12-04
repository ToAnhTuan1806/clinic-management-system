package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.SpecialtyRepository;
import java.net.http.HttpResponse;
import java.util.*;
import java.util.concurrent.*;
import java.util.concurrent.atomic.AtomicReference;
import org.aopalliance.intercept.MethodInterceptor;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.springframework.aop.framework.Advised;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.*;

@Tag("mysql") @ActiveProfiles("mysql-integration")
class MySqlPriceConfirmationTest extends PriceConfirmationHttpTestSupport {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r){MySqlTestDatabase.properties(r);}
    @Autowired SpecialtyRepository specialties;
    @ParameterizedTest @CsvSource({"price,true","price,false","deposit,true","deposit,false","zero,true","zero,false"})
    void lockedCatalogAndConfirmedCheckoutHaveDeterministicWinner(String change,boolean catalogFirst) throws Exception {
        var quote=request("locked-quote");var patch=new HashMap<String,Object>();patch.put("expectedVersion",0);
        if(change.equals("price")) patch.put("priceVnd","400000");else patch.put("depositVnd","60000");
        if(change.equals("zero")) {jdbc.update("UPDATE medical_services SET deposit_vnd=0 WHERE id=9101");quote.put("expectedDepositVnd","0");}
        var acquired=new CountDownLatch(1);var waiting=new CountDownLatch(1);var release=new CountDownLatch(1);var owner=new AtomicReference<Thread>();
        MethodInterceptor gate=call->{if(!call.getMethod().getName().equals("findLocked")) return call.proceed();
            if(owner.compareAndSet(null,Thread.currentThread())) {Object result=call.proceed();acquired.countDown();assertThat(release.await(20,TimeUnit.SECONDS)).isTrue();return result;}
            if(owner.get()!=Thread.currentThread()) waiting.countDown();return call.proceed();};
        var proxy=(Advised)specialties;proxy.addAdvice(0,gate);
        Callable<HttpResponse<String>> checkout=()->send("POST","/api/v1/appointment-checkouts",quote,Role.PATIENT);
        Callable<HttpResponse<String>> update=()->send("PATCH","/api/v1/medical-services/9101",patch,Role.ADMIN);
        try(var pool=Executors.newFixedThreadPool(2)) {try {
            var first=pool.submit(catalogFirst?update:checkout);assertThat(acquired.await(20,TimeUnit.SECONDS)).isTrue();var second=pool.submit(catalogFirst?checkout:update);assertThat(waiting.await(20,TimeUnit.SECONDS)).isTrue();release.countDown();
            var a=first.get(40,TimeUnit.SECONDS);var b=second.get(40,TimeUnit.SECONDS);
            if(catalogFirst) {data(a,200);error(b,409,"CHECKOUT_PRICE_CHANGED");assertThat(count("appointments")).isZero();assertThat(count("payment_orders")).isZero();}
            else {var created=data(a,201);data(b,200);var replay=data(send("POST","/api/v1/appointment-checkouts",quote,Role.PATIENT),200);assertThat(replay.path("priceVnd")).isEqualTo(created.path("priceVnd"));assertThat(replay.path("depositVnd")).isEqualTo(created.path("depositVnd"));assertThat(count("payment_orders")).isEqualTo(change.equals("zero")?0:1);}
        } finally {release.countDown();pool.shutdownNow();}} finally {proxy.removeAdvice(gate);}
    }
}
