package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.payment.*;
import com.clinicmanagement.repository.PaymentRepository;
import com.clinicmanagement.service.*;
import java.io.*;
import java.nio.charset.StandardCharsets;
import java.nio.file.Path;
import java.time.*;
import java.util.*;
import java.util.concurrent.*;
import org.junit.jupiter.api.*;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.test.context.*;
import org.springframework.test.util.ReflectionTestUtils;
import tools.jackson.databind.JsonNode;

@Tag("mysql") @ActiveProfiles("mysql-integration")
@TestPropertySource(properties={"server.address=127.0.0.1","logging.level.root=WARN","logging.level.org.springframework=WARN","logging.level.org.hibernate=WARN","logging.level.org.hibernate.SQL=OFF","logging.level.org.springframework.jdbc.core=OFF","logging.level.org.springframework.security=WARN","logging.level.org.springframework.web=WARN"})
class MySqlBrowserAcceptanceHarnessTest extends CheckoutHttpFixture {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r){MySqlTestDatabase.properties(r);}
    @Autowired PaymentRepository payments;
    @Autowired PaymentWorker worker;
    @Autowired PaymentProvider provider;
    @Autowired PaymentWebhookService webhook;
    @Autowired PasswordEncoder encoder;
    @Test @Timeout(300) void runPrivateProcessDriverAgainstRealBackend() throws Exception {
        assertThat(provider).isInstanceOf(MockPaymentProvider.class);
        String password="synthetic-browser-only";
        jdbc.update("UPDATE users SET password_hash=?",encoder.encode(password));
        var accounts=new LinkedHashMap<String,Object>();
        for(Role role:Role.values()) accounts.put(role.name(),Map.of("email","checkout-"+role.name().toLowerCase(Locale.ROOT)+"@example.invalid","password",password));
        var command=new ArrayList<String>();String configured=System.getenv("S407_BROWSER_COMMAND_JSON");
        if(configured==null) command.addAll(List.of(System.getenv().getOrDefault("S407_PYTHON",System.getProperty("os.name").startsWith("Windows")?"python":"python3"),"-B",Path.of("../database/qa/payment_harness_smoke.py").toAbsolutePath().normalize().toString()));
        else {var args=mapper.readTree(configured);if(!args.isArray() || args.isEmpty()) throw new IllegalArgumentException("Invalid QA child command.");for(var arg:args) {if(!arg.isString() || arg.asText().isBlank()) throw new IllegalArgumentException("Invalid QA child command.");command.add(arg.asText());}}
        var builder=new ProcessBuilder(command).directory(Path.of("..").toAbsolutePath().normalize().toFile()).redirectError(ProcessBuilder.Redirect.DISCARD);
        var inherited=new HashMap<>(builder.environment());builder.environment().clear();
        for(String key:List.of("PATH","Path","SystemRoot","SYSTEMROOT","TEMP","TMP","HOME","USERPROFILE","PLAYWRIGHT_BROWSERS_PATH","LANG","CI")) if(inherited.containsKey(key)) builder.environment().put(key,inherited.get(key));
        var child=builder.start();
        var pool=Executors.newSingleThreadExecutor();
        var reader=new BufferedReader(new InputStreamReader(child.getInputStream(),StandardCharsets.UTF_8));
        var writer=new BufferedWriter(new OutputStreamWriter(child.getOutputStream(),StandardCharsets.UTF_8));
        try {
            var slots=new ArrayList<Object>();for(int schedule=1;schedule<=2;schedule++) for(int slot=0;slot<6;slot++) slots.add(Map.of("scheduleId",""+(9100+schedule),"startAt",start.plusSeconds((schedule-1)*10800L+slot*1800L).toString()));
            writer.write(mapper.writeValueAsString(Map.of("protocol",1,"baseUrl","http://127.0.0.1:"+port,"serverNow",clock.instant().toString(),"accounts",accounts,"slots",slots,"medicalServiceId","9101","zeroDepositServiceId","9102","patientId","9101","doctorId","9101")));writer.newLine();writer.flush();
            var driver=new TestPaymentDriver(payments,worker,provider,webhook,clock,mapper);
            long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(240);int frames=0;
            while(true) {
                long remaining=deadline-System.nanoTime();if(remaining<=0) throw new IllegalStateException("QA child timed out.");
                String line=pool.submit(()->readFrame(reader)).get(remaining,TimeUnit.NANOSECONDS);if(line==null) break;
                if(++frames>1000) throw new IllegalStateException("QA command limit exceeded.");
                try {
                    var request=mapper.readTree(line);String id=request.path("id").asText();
                    Object result=handle(driver,request);writer.write(mapper.writeValueAsString(Map.of("id",id,"ok",true,"data",result)));writer.newLine();writer.flush();
                } catch(Exception failure) {throw new IllegalStateException("QA command failed at frame "+frames+" ("+failure.getClass().getSimpleName()+"); private frames are never logged.");}
            }
            assertThat(frames).as("Child must exercise the private orchestration protocol").isPositive();
            assertThat(child.waitFor(5,TimeUnit.SECONDS)).isTrue();assertThat(child.exitValue()).as("QA child failed after %s private commands (credentials/output deliberately not logged)",frames).isZero();
        } finally {
            child.descendants().forEach(ProcessHandle::destroyForcibly);child.destroyForcibly();child.waitFor(5,TimeUnit.SECONDS);
            pool.shutdownNow();reader.close();writer.close();assertThat(pool.awaitTermination(5,TimeUnit.SECONDS)).isTrue();
        }
    }
    private static String readFrame(Reader reader) throws IOException {
        var text=new StringBuilder();int value;while((value=reader.read())!=-1 && value!='\n') {if(text.length()>=16384) throw new IOException("QA frame too large.");text.append((char)value);}return value==-1 && text.isEmpty()?null:text.toString();
    }
    private Object handle(TestPaymentDriver driver,JsonNode r) throws Exception {
        String op=r.path("op").asText();
        if(op.equals("advance")) {
            if(!r.path("seconds").isIntegralNumber()) throw new IllegalArgumentException("Invalid QA clock increment.");long seconds=r.path("seconds").asLong();if(seconds<0 || seconds>604800) throw new IllegalArgumentException("Invalid QA clock increment.");
            clock.time.set(clock.instant().plusSeconds(seconds));for(Long id:jdbc.queryForList("SELECT id FROM appointments WHERE status='AWAITING_PAYMENT' AND hold_expires_at<=?",Long.class,PaymentRepository.ts(clock.instant()))) expiration.expire(id);
            return Map.of("serverNow",clock.instant().toString());
        }
        if(op.equals("gate")) {if(!r.path("enabled").isBoolean()) throw new IllegalArgumentException("Invalid QA gate.");ReflectionTestUtils.setField(gate,"enabled",r.path("enabled").asBoolean());return Map.of("enabled",gate.enabled());}
        if(!Set.of("prepare","transfer","await").contains(op) || !r.path("appointmentId").asText().matches("[1-9][0-9]{0,18}")) throw new IllegalArgumentException("Invalid QA command.");
        long appointment=Long.parseLong(r.path("appointmentId").asText());var p=payments.byAppointment(appointment).orElseThrow();
        if(op.equals("prepare")) worker.runOrder(p.id());
        if(op.equals("transfer")) {
            if(!r.path("amountVnd").isString() || !r.path("amountVnd").asText().matches("[1-9][0-9]{0,18}") || !r.path("reference").asText().matches("synthetic-[A-Za-z0-9_-]{1,100}")) throw new IllegalArgumentException("Invalid QA transfer.");
            worker.runOrder(p.id());driver.credit(p,r.path("reference").asText(),Long.parseLong(r.path("amountVnd").asText()));
        }
        long deadline=System.nanoTime()+TimeUnit.SECONDS.toNanos(5);
        while(true) {
            p=payments.find(p.id()).orElseThrow();String status=jdbc.queryForObject("SELECT status FROM appointments WHERE id=?",String.class,appointment);
            if(!op.equals("await") || p.status().equals(r.path("paymentStatus").asText()) && status.equals(r.path("appointmentStatus").asText()))
                return Map.of("paymentId",""+p.id(),"paymentStatus",p.status(),"appointmentStatus",status,"receiptIds",jdbc.queryForList("SELECT CAST(id AS CHAR) FROM cash_receipts WHERE payment_order_id=? ORDER BY id",String.class,p.id()),"appliedCount",jdbc.queryForObject("SELECT COUNT(*) FROM cash_receipts WHERE payment_order_id=? AND reconciliation_status='APPLIED'",Long.class,p.id()),"reviewCount",jdbc.queryForObject("SELECT COUNT(*) FROM cash_receipts WHERE payment_order_id=? AND reconciliation_status='REVIEW'",Long.class,p.id()));
            if(System.nanoTime()>=deadline) throw new IllegalStateException("Authoritative payment state timed out.");Thread.sleep(25);
        }
    }
}
