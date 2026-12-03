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
        registry.add("spring.flyway.target", () -> "14");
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
                assertThat(migration.migrate().migrationsExecuted).isOne();
                assertV14(migration);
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
            };
        }
    }

    @Test
    void freshV1ThroughV14ValidatesSchemaAndConstraints() throws Exception {
        var fresh = AuditLogSchemaTest.flyway("S4_V14_FRESH_URL", "14");
        assertThat(fresh.info().applied()).as("Fresh database must be empty").isEmpty();
        assertThat(fresh.migrate().migrationsExecuted).isEqualTo(14);
        assertV14(fresh);
        MySqlStartupTest.assertUserSchema(fresh.getConfiguration().getDataSource());
        assertConstraints(new JdbcTemplate(fresh.getConfiguration().getDataSource()));
        assertThat(fresh.info().current().getChecksum()).isEqualTo(flyway.info().current().getChecksum());
        assertThat(fresh.migrate().migrationsExecuted).isZero();
    }

    @Test
    void upgradedV14StartsWithHibernateValidateAndEnforcesConstraints() throws Exception {
        assertV14(flyway);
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
