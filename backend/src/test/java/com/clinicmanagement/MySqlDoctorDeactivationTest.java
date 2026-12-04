package com.clinicmanagement;

import static org.assertj.core.api.Assertions.assertThat;

import com.clinicmanagement.entity.Role;
import com.clinicmanagement.repository.DoctorRepository;
import com.clinicmanagement.repository.AppointmentRepository;
import com.clinicmanagement.repository.PatientRepository;
import com.clinicmanagement.repository.UserRepository;
import java.net.http.HttpResponse;
import java.util.List;
import java.util.Map;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import org.aopalliance.intercept.MethodInterceptor;
import org.junit.jupiter.api.RepeatedTest;
import org.junit.jupiter.params.ParameterizedTest;
import org.junit.jupiter.params.provider.CsvSource;
import org.junit.jupiter.api.Tag;
import org.springframework.aop.framework.Advised;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.test.context.ActiveProfiles;
import org.springframework.test.context.DynamicPropertyRegistry;
import org.springframework.test.context.DynamicPropertySource;

@Tag("mysql")
@ActiveProfiles("mysql-integration")
class MySqlDoctorDeactivationTest extends DoctorDeactivationTestSupport {
    @Autowired private DoctorRepository doctors;
    @Autowired private UserRepository users;
    @Autowired private AppointmentRepository appointments;
    @Autowired private PatientRepository patients;

    @DynamicPropertySource
    static void database(DynamicPropertyRegistry registry) { MySqlTestDatabase.properties(registry); }

    @RepeatedTest(3)
    void dc11BookingWinsAndDeactivationSeesNewCommit() throws Exception {
        var result = ordered(this::book, this::deactivate);
        assertThat(result.getFirst().statusCode()).isEqualTo(201);
        conflict(result.getLast(), "DOCTOR_HAS_ACTIVE_APPOINTMENTS");
        assertThat(active()).isTrue();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM appointments", Long.class)).isOne();
        assertThat(jdbc.queryForObject("SELECT version FROM appointments", Long.class)).isZero();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isOne();
        var before = snapshot();
        assertThat(book().statusCode()).isEqualTo(200);
        assertThat(snapshot()).isEqualTo(before);
    }

    @RepeatedTest(3)
    void dc12DeactivationWinsAndBookingRefreshesPreviouslyLoadedDoctor() throws Exception {
        var result = ordered(this::deactivate, this::book);
        assertThat(result.getFirst().statusCode()).isEqualTo(200);
        conflict(result.getLast(), "DOCTOR_INACTIVE");
        assertThat(active()).isFalse();
        for (String table : List.of("appointments", "notifications", "audit_logs")) {
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Long.class)).isZero();
        }
    }

    @ParameterizedTest(name = "DC13/DC14 repeat {1}, deactivate first={0}")
    @CsvSource({"true,1", "true,2", "true,3", "false,1", "false,2", "false,3"})
    void dc13RescheduleAndDeactivationPreserveInvariantWithoutDeadlock(boolean deactivateFirst, int repetition) throws Exception {
        seedAppointment("PENDING", start.plusSeconds(1800));
        var result = deactivateFirst ? ordered(this::deactivate, this::move) : ordered(this::move, this::deactivate);
        conflict(result.get(deactivateFirst ? 0 : 1), "DOCTOR_HAS_ACTIVE_APPOINTMENTS");
        assertThat(result.get(deactivateFirst ? 1 : 0).statusCode()).isEqualTo(200);
        assertThat(active()).isTrue();
        assertThat(jdbc.queryForObject("SELECT version FROM appointments WHERE id=9701", Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT schedule_id FROM appointments WHERE id=9701", Long.class)).isEqualTo(9702);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isOne();
    }

    @RepeatedTest(3)
    void repeatedCheckInAfterWaitingForDoctorUsesCurrentState() throws Exception {
        seedAppointment("CONFIRMED", clock.instant().plusSeconds(1800));
        var result = ordered(this::checkIn, this::checkIn);
        assertThat(result).allSatisfy(response -> assertThat(response.statusCode()).isEqualTo(200));
        assertThat(jdbc.queryForObject("SELECT version FROM appointments WHERE id=9701", Long.class)).isEqualTo(1);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isOne();
    }

    @RepeatedTest(3)
    void delayedCheckInAndMedicalRecordCreationDoNotInvertUserAndAppointmentLocks() throws Exception {
        seedAppointment("CONFIRMED", clock.instant().plusSeconds(1800));
        var initialRead = new CountDownLatch(1);
        var resumeCheckIn = new CountDownLatch(1);
        var appointmentLocked = new CountDownLatch(1);
        var resumeCreation = new CountDownLatch(1);
        var doctorLocked = new CountDownLatch(1);
        var delayedThread = new AtomicReference<Thread>();
        var calls = new AtomicInteger();
        MethodInterceptor userGate = invocation -> {
            if (invocation.getMethod().getName().equals("findLocked") && calls.incrementAndGet() == 1) {
                delayedThread.set(Thread.currentThread());
                initialRead.countDown();
                assertThat(resumeCheckIn.await(20, TimeUnit.SECONDS)).isTrue();
            }
            return invocation.proceed();
        };
        MethodInterceptor appointmentGate = invocation -> {
            Object result = invocation.proceed();
            if (invocation.getMethod().getName().equals("findLockedForExamination")) {
                appointmentLocked.countDown();
                assertThat(resumeCreation.await(20, TimeUnit.SECONDS)).isTrue();
            }
            return result;
        };
        MethodInterceptor doctorGate = invocation -> {
            Object result = invocation.proceed();
            if (invocation.getMethod().getName().equals("findLocked") && Thread.currentThread() == delayedThread.get()) {
                doctorLocked.countDown();
            }
            return result;
        };
        var patientProxy = (Advised) patients;
        var appointmentProxy = (Advised) appointments;
        var doctorProxy = (Advised) doctors;
        patientProxy.addAdvice(0, userGate);
        appointmentProxy.addAdvice(0, appointmentGate);
        doctorProxy.addAdvice(0, doctorGate);
        try (var pool = Executors.newFixedThreadPool(2)) {
            try {
                var delayed = pool.submit(this::checkIn);
                assertThat(initialRead.await(20, TimeUnit.SECONDS)).as("delayed request read CONFIRMED").isTrue();
                assertThat(checkIn().statusCode()).isEqualTo(200);
                var creation = pool.submit(() -> send("POST", "/api/v1/medical-records", Map.of("appointmentId", 9701), Role.DOCTOR));
                assertThat(appointmentLocked.await(20, TimeUnit.SECONDS)).as("creation owns appointment before user FK").isTrue();
                resumeCheckIn.countDown();
                assertThat(doctorLocked.await(20, TimeUnit.SECONDS)).as("delayed request owns user and doctor").isTrue();
                resumeCreation.countDown();
                assertThat(delayed.get(40, TimeUnit.SECONDS).statusCode()).isEqualTo(200);
                assertThat(creation.get(40, TimeUnit.SECONDS).statusCode()).isEqualTo(201);
            } finally { resumeCheckIn.countDown(); resumeCreation.countDown(); pool.shutdownNow(); }
        } finally {
            patientProxy.removeAdvice(userGate);
            appointmentProxy.removeAdvice(appointmentGate);
            doctorProxy.removeAdvice(doctorGate);
        }
        assertThat(jdbc.queryForObject("SELECT status FROM appointments WHERE id=9701", String.class)).isEqualTo("IN_PROGRESS");
        assertThat(jdbc.queryForObject("SELECT version FROM appointments WHERE id=9701", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM medical_records", Long.class)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isZero();
    }

    @RepeatedTest(3)
    void patientRelinkValidationAndBookingUseCompatibleParentOrder() throws Exception {
        var patientLocked = new CountDownLatch(1);
        var resumePatient = new CountDownLatch(1);
        var bookingWaiting = new CountDownLatch(1);
        var calls = new AtomicInteger();
        MethodInterceptor patientGate = invocation -> {
            if (!invocation.getMethod().getName().equals("findLocked")) return invocation.proceed();
            if (calls.incrementAndGet() == 1) {
                Object result = invocation.proceed();
                patientLocked.countDown();
                assertThat(resumePatient.await(20, TimeUnit.SECONDS)).isTrue();
                return result;
            }
            bookingWaiting.countDown();
            return invocation.proceed();
        };
        var patientProxy = (Advised) patients;
        patientProxy.addAdvice(0, patientGate);
        long doctorUserId = jdbc.queryForObject("SELECT user_id FROM doctors WHERE id=9701", Long.class);
        try (var pool = Executors.newFixedThreadPool(2)) {
            try {
                var relink = pool.submit(() -> send("PATCH", "/api/v1/patients/9701", Map.of("userId", doctorUserId), Role.RECEPTIONIST));
                assertThat(patientLocked.await(20, TimeUnit.SECONDS)).as("patient patch owns patient before user validation").isTrue();
                var booking = pool.submit(this::book);
                assertThat(bookingWaiting.await(20, TimeUnit.SECONDS)).as("booking waits for patient before locking doctor user").isTrue();
                resumePatient.countDown();
                assertThat(booking.get(40, TimeUnit.SECONDS).statusCode()).isEqualTo(201);
                conflict(relink.get(40, TimeUnit.SECONDS), "USER_NOT_ELIGIBLE");
            } finally { resumePatient.countDown(); pool.shutdownNow(); }
        } finally { patientProxy.removeAdvice(patientGate); }
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM appointments", Long.class)).isOne();
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM notifications", Long.class)).isEqualTo(2);
        assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM audit_logs", Long.class)).isOne();
    }

    @RepeatedTest(3)
    void bookingRechecksPatientOwnershipAfterConcurrentRelink() throws Exception {
        jdbc.update("INSERT INTO users(id,email,password_hash,full_name,role,status,created_at,updated_at) "
                + "VALUES(9801,'relink@deactivation.invalid','synthetic-not-login','Synthetic relink','PATIENT','ACTIVE',?,?)",
                java.sql.Timestamp.from(clock.instant()), java.sql.Timestamp.from(clock.instant()));
        var patientLocked = new CountDownLatch(1);
        var resumeRelink = new CountDownLatch(1);
        var bookingWaiting = new CountDownLatch(1);
        var calls = new AtomicInteger();
        MethodInterceptor gate = invocation -> {
            if (!invocation.getMethod().getName().equals("findLocked")) return invocation.proceed();
            if (calls.incrementAndGet() == 1) {
                Object result = invocation.proceed();
                patientLocked.countDown();
                assertThat(resumeRelink.await(20, TimeUnit.SECONDS)).isTrue();
                return result;
            }
            bookingWaiting.countDown();
            return invocation.proceed();
        };
        var proxy = (Advised) patients;
        proxy.addAdvice(0, gate);
        try (var pool = Executors.newFixedThreadPool(2)) {
            try {
                var relink = pool.submit(() -> send("PATCH", "/api/v1/patients/9701", Map.of("userId", 9801), Role.RECEPTIONIST));
                assertThat(patientLocked.await(20, TimeUnit.SECONDS)).isTrue();
                var booking = pool.submit(() -> send("POST", "/api/v1/appointments", Map.of("scheduleId", "9701",
                        "startAt", start.toString(), "requestKey", "dc-relink"), Role.PATIENT));
                assertThat(bookingWaiting.await(20, TimeUnit.SECONDS)).as("old owner was resolved before relink committed").isTrue();
                resumeRelink.countDown();
                assertThat(relink.get(40, TimeUnit.SECONDS).statusCode()).isEqualTo(200);
                var rejected = booking.get(40, TimeUnit.SECONDS);
                assertThat(rejected.statusCode()).isEqualTo(404);
                assertThat(mapper.readTree(rejected.body()).path("code").asText()).isEqualTo("RESOURCE_NOT_FOUND");
            } finally { resumeRelink.countDown(); pool.shutdownNow(); }
        } finally { proxy.removeAdvice(gate); }
        assertThat(jdbc.queryForObject("SELECT user_id FROM patients WHERE id=9701", Long.class)).isEqualTo(9801);
        for (String table : List.of("appointments", "notifications", "audit_logs")) {
            assertThat(jdbc.queryForObject("SELECT COUNT(*) FROM " + table, Long.class)).isZero();
        }
    }

    private HttpResponse<String> checkIn() throws Exception {
        return send("POST", "/api/v1/appointments/9701/check-in", Map.of("expectedVersion", 0), Role.RECEPTIONIST);
    }

    // First request owns the doctor; second has read its entity before attempting the user/doctor lock order.
    private List<HttpResponse<String>> ordered(Callable<HttpResponse<String>> first, Callable<HttpResponse<String>> second) throws Exception {
        var acquired = new CountDownLatch(1);
        var waiting = new CountDownLatch(1);
        var release = new CountDownLatch(1);
        var calls = new AtomicInteger();
        MethodInterceptor doctorGate = invocation -> {
            if (!invocation.getMethod().getName().equals("findLocked") || calls.incrementAndGet() != 1) return invocation.proceed();
            Object result = invocation.proceed();
            acquired.countDown();
            assertThat(release.await(20, TimeUnit.SECONDS)).as("release doctor owner").isTrue();
            return result;
        };
        MethodInterceptor userGate = invocation -> {
            if (invocation.getMethod().getName().equals("findLocked") && acquired.getCount() == 0) waiting.countDown();
            return invocation.proceed();
        };
        var patientProxy = (Advised) patients;
        patientProxy.addAdvice(0, userGate);
        var doctorProxy = (Advised) doctors;
        var userProxy = (Advised) users;
        doctorProxy.addAdvice(0, doctorGate);
        userProxy.addAdvice(0, userGate);
        try (var pool = Executors.newFixedThreadPool(2)) {
            try {
                var a = pool.submit(first);
                assertThat(acquired.await(20, TimeUnit.SECONDS)).as("first request holds doctor").isTrue();
                var b = pool.submit(second);
                assertThat(waiting.await(20, TimeUnit.SECONDS)).as("second request reached parent lock").isTrue();
                release.countDown();
                return List.of(a.get(40, TimeUnit.SECONDS), b.get(40, TimeUnit.SECONDS));
            } finally { release.countDown(); pool.shutdownNow(); }
        } finally { doctorProxy.removeAdvice(doctorGate); userProxy.removeAdvice(userGate); patientProxy.removeAdvice(userGate); }
    }
}
