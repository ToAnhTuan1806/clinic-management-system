package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.PaymentRepository;
import java.nio.file.*;
import java.time.*;
import java.util.*;
import org.junit.jupiter.api.*;
import org.springframework.test.context.*;

@Tag("mysql") @ActiveProfiles("mysql-integration")
class MySqlLedgerReadinessTest extends CheckoutHttpFixture {
    @DynamicPropertySource static void database(DynamicPropertyRegistry r){MySqlTestDatabase.properties(r);}
    private long statements() {return Long.parseLong(jdbc.queryForMap("SHOW GLOBAL STATUS LIKE 'Questions'").get("Value").toString());}
    @Test @Timeout(300) void measureBoundedSyntheticLedgerWithoutCapacityClaims() throws Exception {
        var request=request("ledger-template");request.put("medicalServiceId","9102");request.put("expectedDepositVnd","0");
        String template=data(send("POST","/api/v1/appointment-checkouts",request,Role.PATIENT),201).path("appointmentId").asText();
        var results=new ArrayList<Object>();
        for(int i=1;i<=200;i++) {
            // Clinical history fixture only; all bills, receipts and allocations below use actual HTTP mutations.
            jdbc.update("""
                INSERT INTO appointments(appointment_code,patient_id,doctor_id,schedule_id,created_by,start_at_utc,end_at_utc,status,
                  request_key,request_fingerprint,created_at,updated_at,booking_mode,medical_service_id,service_code_snapshot,
                  service_name_snapshot,price_snapshot_vnd,deposit_snapshot_vnd,slot_minutes_snapshot,refund_policy_version,
                  refund_anchor_start_at,financial_owner_user_id)
                SELECT ?,patient_id,doctor_id,schedule_id,created_by,?,?,'COMPLETED',?,request_fingerprint,created_at,updated_at,
                  booking_mode,medical_service_id,service_code_snapshot,service_name_snapshot,price_snapshot_vnd,deposit_snapshot_vnd,
                  slot_minutes_snapshot,refund_policy_version,?,financial_owner_user_id FROM appointments WHERE id=?
                ""","S407-LEDGER-"+i,PaymentRepository.ts(start.minusSeconds(86400L*30).plusSeconds(i*1800L)),PaymentRepository.ts(start.minusSeconds(86400L*30).plusSeconds((i+1)*1800L)),"ledger-"+i,PaymentRepository.ts(start.minusSeconds(86400L*30).plusSeconds(i*1800L)),template);
            String id=jdbc.queryForObject("SELECT id FROM appointments WHERE appointment_code=?",String.class,"S407-LEDGER-"+i);
            var bill=data(send("POST","/api/v1/appointments/"+id+"/bill",Map.of("requestKey","ledger-bill-"+i),Role.ADMIN),201);
            bill=data(send("POST","/api/v1/appointments/"+id+"/bill/issuance",Map.of("expectedVersion",0),Role.ADMIN),200);
            if(i%2==0) data(send("POST","/api/v1/bills/"+bill.path("id").asText()+"/receipts",Map.of("amountVnd","300000","method","CASH","requestKey","ledger-cash-"+i,"expectedVersion",bill.path("version").asLong()),Role.ADMIN),201);
            if(i==50 || i==200) {
                for(int size:List.of(5,20)) {
                    long before=statements(),heapBefore=Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory(),started=System.nanoTime();
                    var page=data(send("GET","/api/v1/bills?page=0&size="+size,null,Role.ADMIN),200);
                    long millis=(System.nanoTime()-started)/1_000_000,queries=statements()-before-1;
                    assertThat(page.path("items").size()).isEqualTo(size);assertThat(page.path("totalElements").asLong()).isEqualTo(i);
                    results.add(Map.of("bills",i,"receipts",i/2,"operation","bills","pageSize",size,"mysqlStatementsDelta",queries,"latencyMs",millis,"heapBeforeBytes",heapBefore,"heapAfterBytes",Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory()));
                }
                long before=statements(),started=System.nanoTime();var report=data(send("GET","/api/v1/reports/financial",null,Role.ADMIN),200);
                long millis=(System.nanoTime()-started)/1_000_000,queries=statements()-before-1;
                assertThat(report.path("summary").path("serviceRevenueVnd").asText()).isEqualTo(""+(i*300000L));assertThat(report.path("summary").path("outstandingVnd").asText()).isEqualTo(""+(i/2*300000L));
                results.add(Map.of("bills",i,"receipts",i/2,"operation","report","mysqlStatementsDelta",queries,"latencyMs",millis,"heapAfterBytes",Runtime.getRuntime().totalMemory()-Runtime.getRuntime().freeMemory()));
            }
        }
        Files.writeString(Path.of("build/s407-ledger-readiness.json"),mapper.writeValueAsString(Map.of("dataset","synthetic completed SERVICE appointments; actual HTTP bills/manual receipts; no refunds","mysql",jdbc.queryForObject("SELECT VERSION()",String.class),"jdk",System.getProperty("java.version"),"os",System.getProperty("os.name"),"maxHeapBytes",Runtime.getRuntime().maxMemory(),"metrics",results,"limits","MySQL Questions delta includes auth/transaction statements and possible QA background traffic; heap samples are not peak/live-object measurements; no production capacity claim")));
    }
}
