package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;

import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import org.flywaydb.core.Flyway;
import org.junit.jupiter.api.Tag;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.flyway.autoconfigure.FlywayMigrationStrategy;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Import;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

@Tag("mysql")
@ActiveProfiles("mysql-integration")
@SpringBootTest(properties = "spring.jpa.hibernate.ddl-auto=validate")
@Import(MySqlMigrationTest.UpgradeFromV13.class)
class MySqlMigrationTest extends TestSecurityProperties {
    @Autowired private Flyway flyway;
    @Autowired private JdbcTemplate jdbc;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) {
        MySqlTestDatabase.properties(registry);
        String url = System.getenv("S4_V14_UPGRADE_URL");
        MySqlTestDatabase.requireIsolatedUrl(url);
        registry.add("spring.datasource.url", () -> url);
        registry.add("spring.flyway.target", () -> "18");
    }

    @TestConfiguration(proxyBeanMethods = false)
    static class UpgradeFromV13 {
        @Bean
        FlywayMigrationStrategy preserveV13ThenMigrate() {
            return migration -> {
                var old = AuditLogSchemaTest.flyway("S4_V14_UPGRADE_URL", "13");
                assertThat(old.info().applied()).as("Upgrade database must be empty").isEmpty();
                assertThat(old.migrate().migrationsExecuted).isEqualTo(13);
                var db = new JdbcTemplate(old.getConfiguration().getDataSource());
                PrescriptionSchemaTest.seed(db);
                db.update("UPDATE users SET phone='0901234567', address='Synthetic address', "
                        + "last_login_at='2026-11-02 03:04:05.123456', status='DISABLED' WHERE id=50");
                db.update("INSERT INTO prescriptions(id,medical_record_id,created_by,created_at,updated_at) "
                        + "VALUES(1,1,1,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))");
                db.update("INSERT INTO prescription_items(prescription_id,medication_name,quantity,dosage,frequency,duration_days,sort_order) "
                        + "VALUES(1,'Synthetic medicine',2,'Synthetic dosage','daily',1,0)");
                NotificationSchemaTest.insert(db, 3, 4, "APPOINTMENT_CREATED", "s4-v14-legacy");
                AuditLogSchemaTest.insert(db, 3L, "PATIENT", "PROFILE_UPDATED", "USER", 3L, "SUCCESS", "s4-v14-legacy");

                Map<String, List<Map<String, Object>>> before = new LinkedHashMap<>();
                for (String table : db.queryForList("SELECT table_name FROM information_schema.tables "
                        + "WHERE table_schema=DATABASE() AND table_type='BASE TABLE'", String.class)) {
                    String order = table.equals("flyway_schema_history") ? "installed_rank" : "id";
                    before.put(table, db.queryForList("SELECT * FROM " + table + " ORDER BY " + order));
                }
                var v14 = Flyway.configure().configuration(migration.getConfiguration()).target("14").load();
                assertThat(v14.migrate().migrationsExecuted).isOne();
                assertV14(v14);
                for (var entry : before.entrySet()) {
                    String table = entry.getKey();
                    if (table.equals("users")) {
                        for (var user : entry.getValue()) {
                            user.put("auth_provider", "LOCAL");
                            user.put("google_sub", null);
                        }
                    }
                    String filter = table.equals("flyway_schema_history") ? " WHERE version<>'14'" : "";
                    String order = table.equals("flyway_schema_history") ? "installed_rank" : "id";
                    assertThat(db.queryForList("SELECT * FROM " + table + filter + " ORDER BY " + order))
                            .as("V13 data preserved: %s", table).isEqualTo(entry.getValue());
                }
                Map<String, List<Map<String, Object>>> atV14 = new LinkedHashMap<>();
                for (String table : before.keySet()) {
                    if (!table.equals("flyway_schema_history")) atV14.put(table, db.queryForList("SELECT * FROM " + table + " ORDER BY id"));
                }
                var v15 = Flyway.configure().configuration(migration.getConfiguration()).target("15").load();
                assertThat(v15.migrate().migrationsExecuted).isOne();
                assertThat(v15.validateWithResult().validationSuccessful).isTrue();
                assertThat(v15.info().applied()).hasSize(15);
                for (var entry : atV14.entrySet())
                    assertThat(db.queryForList("SELECT * FROM " + entry.getKey() + " ORDER BY id"))
                            .as("V14 data preserved: %s",entry.getKey()).isEqualTo(entry.getValue());
                assertThat(db.queryForObject("SELECT COUNT(*) FROM medical_services",Long.class)).isZero();
                db.update("INSERT INTO medical_services(code,name,specialty_id,price_vnd,deposit_vnd,slot_minutes,created_at,updated_at) SELECT 'UPGRADE_SERVICE','Synthetic upgrade service',MIN(id),100000,10000,30,UTC_TIMESTAMP(6),UTC_TIMESTAMP(6) FROM specialties");
                Map<String,List<Map<String,Object>>> atV15=new LinkedHashMap<>();
                for(String table:db.queryForList("SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND table_name<>'flyway_schema_history'",String.class))
                    atV15.put(table,db.queryForList("SELECT * FROM "+table+" ORDER BY id"));
                var v16 = Flyway.configure().configuration(migration.getConfiguration()).target("16").load();
                assertThat(v16.migrate().migrationsExecuted).isOne();
                for(var entry:atV15.entrySet()) {
                    var actual=db.queryForList("SELECT * FROM "+entry.getKey()+" ORDER BY id");
                    if(entry.getKey().equals("appointments")) {
                        for(var row:actual) {
                            assertThat(row.get("booking_mode")).isEqualTo("LEGACY");
                            for(String column:List.of("medical_service_id","service_code_snapshot","service_name_snapshot","price_snapshot_vnd","deposit_snapshot_vnd","slot_minutes_snapshot","refund_policy_version","refund_anchor_start_at","financial_owner_user_id","hold_expires_at")) {
                                assertThat(row.get(column)).isNull();row.remove(column);
                            }
                            row.remove("booking_mode");
                        }
                    }
                    assertThat(actual).as("V15 data preserved: %s",entry.getKey()).isEqualTo(entry.getValue());
                }
                assertThat(v16.validateWithResult().validationSuccessful).isTrue();
                assertThat(v16.info().applied()).hasSize(16);
                db.update("""
                    INSERT INTO appointments(appointment_code,patient_id,doctor_id,schedule_id,created_by,
                      start_at_utc,end_at_utc,status,request_key,request_fingerprint,created_at,updated_at,
                      booking_mode,medical_service_id,service_code_snapshot,service_name_snapshot,
                      price_snapshot_vnd,deposit_snapshot_vnd,slot_minutes_snapshot,refund_policy_version,
                      refund_anchor_start_at,financial_owner_user_id,hold_expires_at)
                    SELECT 'S405-OLD-HOLD',1,1,1,3,'2026-11-01 11:00:00','2026-11-01 11:30:00',
                      'AWAITING_PAYMENT','s405-old-hold',REPEAT('b',64),'2026-11-01 00:00:00','2026-11-01 00:00:00',
                      'SERVICE',id,code,name,price_vnd,deposit_vnd,slot_minutes,'S4-V1',
                      '2026-11-01 11:00:00',3,'2026-11-01 00:10:00' FROM medical_services WHERE code='UPGRADE_SERVICE'
                    """);
                Map<String,List<Map<String,Object>>> atV16=new LinkedHashMap<>();
                for(String table:atV15.keySet()) atV16.put(table,db.queryForList("SELECT * FROM "+table+" ORDER BY id"));
                var v17 = Flyway.configure().configuration(migration.getConfiguration()).target("17").load();
                assertThat(v17.migrate().migrationsExecuted).isOne();
                for(var entry:atV16.entrySet()) assertThat(db.queryForList("SELECT * FROM "+entry.getKey()+" ORDER BY id")).as("V16 preserved: %s",entry.getKey()).isEqualTo(entry.getValue());
                for(String table:List.of("payment_orders","cash_receipts","payment_webhook_events")) assertThat(db.queryForObject("SELECT COUNT(*) FROM "+table,Long.class)).isZero();
                assertThat(v17.info().applied()).hasSize(17);
                db.update("INSERT INTO payment_orders(appointment_id,provider,channel,order_code,amount_vnd,hold_expires_at,next_attempt_at,created_at,updated_at) SELECT id,'MOCK','synthetic-upgrade',123456,10000,hold_expires_at,created_at,created_at,updated_at FROM appointments WHERE appointment_code='S405-OLD-HOLD'");
                db.update("INSERT INTO cash_receipts(provider,channel,transaction_reference,order_code,payment_link_id,payment_order_id,amount_vnd,transaction_at,reconciliation_status,review_reason,created_at) SELECT 'MOCK',channel,'synthetic-upgrade-receipt',order_code,'synthetic-link',id,10000,created_at,'REVIEW','LATE_PAYMENT',created_at FROM payment_orders");
                Map<String,List<Map<String,Object>>> atV17=new LinkedHashMap<>();
                for(String table:db.queryForList("SELECT table_name FROM information_schema.tables WHERE table_schema=DATABASE() AND table_type='BASE TABLE' AND table_name<>'flyway_schema_history'",String.class))
                    atV17.put(table,db.queryForList("SELECT * FROM "+table+" ORDER BY id"));
                assertThat(migration.migrate().migrationsExecuted).isOne();
                for(var entry:atV17.entrySet()) {
                    var actual=db.queryForList("SELECT * FROM "+entry.getKey()+" ORDER BY id");
                    for(var row:actual) for(String column:List.copyOf(row.keySet()))
                        if(!entry.getValue().isEmpty() && !entry.getValue().getFirst().containsKey(column)) {assertThat(row.get(column)).isNull();row.remove(column);}
                    assertThat(actual).as("V17 preserved: %s",entry.getKey()).isEqualTo(entry.getValue());
                }
                for(String table:List.of("refunds","bills","receipt_allocations")) assertThat(db.queryForObject("SELECT COUNT(*) FROM "+table,Long.class)).isZero();
                AuditLogSchemaTest.reject(()->db.update("INSERT INTO cash_receipts(provider,channel,transaction_reference,order_code,payment_link_id,amount_vnd,transaction_at,reconciliation_status,created_at) VALUES('MOCK','synthetic-upgrade','synthetic-upgrade-receipt',123456,'synthetic-link',1,UTC_TIMESTAMP(6),'REVIEW',UTC_TIMESTAMP(6))"),1062);
                AuditLogSchemaTest.reject(()->db.update("UPDATE cash_receipts SET amount_vnd=0"),3819);
                AuditLogSchemaTest.reject(()->db.update("DELETE FROM payment_orders"),1451);
                assertThat(migration.info().applied()).hasSize(18);
                assertThat(migration.validateWithResult().validationSuccessful).isTrue();
                assertThat(migration.migrate().migrationsExecuted).isZero();
            };
        }
    }

    @Test
    void freshV1ThroughV18PreservesHistoricalCheckpoints() throws Exception {
        var fresh = AuditLogSchemaTest.flyway("S4_V14_FRESH_URL", "14");
        assertThat(fresh.info().applied()).as("Fresh database must be empty").isEmpty();
        assertThat(fresh.migrate().migrationsExecuted).isEqualTo(14);
        assertV14(fresh);
        MySqlStartupTest.assertUserSchema(fresh.getConfiguration().getDataSource());
        assertConstraints(new JdbcTemplate(fresh.getConfiguration().getDataSource()));
        assertThat(fresh.migrate().migrationsExecuted).isZero();
        var v15 = Flyway.configure().configuration(fresh.getConfiguration()).target("15").load();
        assertThat(v15.migrate().migrationsExecuted).isOne();
        assertThat(v15.validateWithResult().validationSuccessful).isTrue();
        assertThat(v15.info().applied()).hasSize(15);
        assertThat(v15.migrate().migrationsExecuted).isZero();
        var v16=Flyway.configure().configuration(fresh.getConfiguration()).target("16").load();
        assertThat(v16.migrate().migrationsExecuted).isOne();
        assertThat(v16.validateWithResult().validationSuccessful).isTrue();
        assertThat(v16.info().applied()).hasSize(16);
        var v17=Flyway.configure().configuration(fresh.getConfiguration()).target("17").load();
        assertThat(v17.migrate().migrationsExecuted).isOne();
        assertThat(v17.validateWithResult().validationSuccessful).isTrue();
        assertThat(v17.info().applied()).hasSize(17);
        assertThat(v17.migrate().migrationsExecuted).isZero();
        var v18=Flyway.configure().configuration(fresh.getConfiguration()).target("18").load();
        assertThat(v18.migrate().migrationsExecuted).isOne();
        assertThat(v18.validateWithResult().validationSuccessful).isTrue();
        assertThat(v18.info().applied()).hasSize(18);
        assertThat(v18.info().current().getChecksum()).isEqualTo(flyway.info().current().getChecksum());
        assertThat(v18.migrate().migrationsExecuted).isZero();
    }

    @Test
    void upgradedV18StartsWithHibernateValidateAndEnforcesV14Constraints() throws Exception {
        assertThat(flyway.validateWithResult().validationSuccessful).isTrue();
        assertThat(flyway.info().applied()).hasSize(18);
        assertThat(flyway.info().current().getVersion().getVersion()).isEqualTo("18");
        MySqlStartupTest.assertUserSchema(jdbc.getDataSource());
        assertConstraints(jdbc);
        assertThat(flyway.migrate().migrationsExecuted).isZero();
    }

    private static void assertV14(Flyway migration) {
        assertThat(migration.validateWithResult().validationSuccessful).isTrue();
        assertThat(migration.info().applied()).hasSize(14);
        assertThat(migration.info().current().getVersion().getVersion()).isEqualTo("14");
        assertThat(migration.info().pending()).isEmpty();
    }

    private static void assertConstraints(JdbcTemplate db) {
        db.update("""
                INSERT INTO users(email,password_hash,full_name,role,status,created_at,updated_at)
                VALUES('s4-local-1@example.test','synthetic-not-login','Synthetic local','PATIENT','ACTIVE',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6)),
                      ('s4-local-2@example.test','synthetic-not-login','Synthetic local','PATIENT','ACTIVE',UTC_TIMESTAMP(6),UTC_TIMESTAMP(6))
                """);
        assertThat(db.queryForList("SELECT auth_provider FROM users WHERE email LIKE 's4-local-%'", String.class))
                .containsExactly("LOCAL", "LOCAL");
        assertThat(db.queryForObject("SELECT COUNT(*) FROM users WHERE email LIKE 's4-local-%' AND google_sub IS NULL", Long.class))
                .isEqualTo(2);
        assertThat(db.update("UPDATE users SET auth_provider='GOOGLE',google_sub=? WHERE email='s4-local-1@example.test'",
                "1".repeat(255))).isOne();
        assertThat(db.queryForObject("SELECT google_sub FROM users WHERE email='s4-local-1@example.test'", String.class))
                .isEqualTo("1".repeat(255));
        AuditLogSchemaTest.reject(() -> db.update("UPDATE users SET google_sub=? WHERE email='s4-local-2@example.test'",
                "2".repeat(256)), 1406);
        AuditLogSchemaTest.reject(() -> db.update("UPDATE users SET google_sub=? WHERE email='s4-local-2@example.test'",
                "1".repeat(255)), 1062);
        AuditLogSchemaTest.reject(() -> db.update("UPDATE users SET auth_provider='INVALID' WHERE email='s4-local-2@example.test'"), 3819);
        AuditLogSchemaTest.reject(() -> db.update("UPDATE users SET auth_provider=NULL WHERE email='s4-local-2@example.test'"), 1048);
        assertThat(db.queryForObject("SELECT auth_provider FROM users WHERE email='s4-local-2@example.test'", String.class))
                .isEqualTo("LOCAL");
        assertThat(db.queryForObject("SELECT google_sub FROM users WHERE email='s4-local-2@example.test'", String.class)).isNull();
    }
}
