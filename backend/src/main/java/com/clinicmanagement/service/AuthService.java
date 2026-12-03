package com.clinicmanagement.service;

import com.clinicmanagement.config.JwtConfig;
import com.clinicmanagement.dto.GoogleLoginRequest;
import com.clinicmanagement.dto.LoginRequest;
import com.clinicmanagement.dto.LoginResponse;
import com.clinicmanagement.dto.RegisterRequest;
import com.clinicmanagement.dto.UserResponse;
import com.clinicmanagement.entity.Patient;
import com.clinicmanagement.entity.Role;
import com.clinicmanagement.entity.User;
import com.clinicmanagement.entity.UserStatus;
import com.clinicmanagement.exception.AuthApiException;
import com.clinicmanagement.repository.PatientRepository;
import com.clinicmanagement.repository.UserRepository;
import com.clinicmanagement.security.GoogleIdTokenVerifier;
import com.clinicmanagement.security.GoogleUserClaims;
import java.time.Clock;
import java.util.UUID;
import java.util.Locale;
import org.springframework.dao.ConcurrencyFailureException;
import org.springframework.dao.DataIntegrityViolationException;
import org.springframework.http.HttpStatus;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.stereotype.Service;
import org.springframework.transaction.annotation.Transactional;
import org.springframework.transaction.PlatformTransactionManager;
import org.springframework.transaction.support.TransactionTemplate;

@Service
public class AuthService {
    private final UserRepository users;
    private final PatientRepository patients;
    private final PasswordEncoder passwords;
    private final JwtTokenService tokens;
    private final Clock clock;
    private final AuditLogService auditLogs;
    private final GoogleIdTokenVerifier googleVerifier;
    private final String dummyHash;
    private final TransactionTemplate googleTransaction;

    public AuthService(UserRepository users, PatientRepository patients, PasswordEncoder passwords,
                       JwtTokenService tokens, Clock clock, AuditLogService auditLogs,
                       GoogleIdTokenVerifier googleVerifier, PlatformTransactionManager transactionManager) {
        this.users = users;
        this.patients = patients;
        this.passwords = passwords;
        this.tokens = tokens;
        this.clock = clock;
        this.auditLogs = auditLogs;
        this.googleVerifier = googleVerifier;
        this.googleTransaction = new TransactionTemplate(transactionManager);
        // Equalize BCrypt work for unknown emails without creating an account.
        this.dummyHash = passwords.encode(UUID.randomUUID().toString());
    }

    @Transactional
    public UserResponse register(RegisterRequest request) {
        if (users.existsByEmail(request.email())) {
            throw duplicateEmail();
        }
        User user = User.registerPatient(request.email(), passwords.encode(request.password()), request.fullName());
        try {
            User saved = users.saveAndFlush(user);
            auditLogs.recordSuccess(saved.getId(), saved.getRole(), AuditLogService.ACTION_USER_REGISTERED,
                    AuditLogService.ENTITY_USER, saved.getId(),
                    "user:" + saved.getId() + ":REGISTERED", null);
            return UserResponse.from(saved);
        } catch (DataIntegrityViolationException exception) {
            // The database UNIQUE constraint also protects simultaneous registrations.
            throw duplicateEmail();
        }
    }

    @Transactional
    public LoginResponse login(LoginRequest request) {
        User user = users.findByEmail(request.email()).orElse(null);
        boolean matches = passwords.matches(request.password(), user == null ? dummyHash : user.getPasswordHash());
        if (!matches || user == null || user.getStatus() != UserStatus.ACTIVE) {
            throw invalidCredentials();
        }
        // Update only login timestamps, never overwrite a concurrent role/status/password change.
        if (users.recordLoginIfActive(user.getId(), clock.instant(), UserStatus.ACTIVE) != 1) {
            throw invalidCredentials();
        }
        user = users.findById(user.getId()).orElseThrow(this::invalidCredentials);
        return new LoginResponse(tokens.issue(user), "Bearer", JwtConfig.ACCESS_TOKEN_LIFETIME.toSeconds(),
                UserResponse.from(user));
    }

    public LoginResponse loginWithGoogle(GoogleLoginRequest request) {
        GoogleUserClaims claims = googleVerifier.verify(request.idToken());
        try {
            return googleTransaction.execute(status -> loginWithVerifiedGoogle(claims));
        } catch (DataIntegrityViolationException | ConcurrencyFailureException exception) {
            // Translate only after rollback; never reuse a failed transaction.
            throw new AuthApiException(HttpStatus.CONFLICT, "GOOGLE_ACCOUNT_CONFLICT",
                    "Unable to sign in with Google due to a concurrent change. Please try again.");
        }
    }

    private LoginResponse loginWithVerifiedGoogle(GoogleUserClaims claims) {
        String email = claims.email().trim().toLowerCase(Locale.ROOT);
        User user = users.findByGoogleSub(claims.subject()).orElse(null);
        User emailOwner = users.findByEmail(email).orElse(null);
        if (user != null && emailOwner != null && !user.getId().equals(emailOwner.getId())) {
            throw googleAccountMismatch();
        }
        if (user == null && emailOwner != null) {
            validateGoogleAccount(emailOwner);
            if (emailOwner.getGoogleSub() != null) {
                throw googleAccountMismatch();
            }
            throw new AuthApiException(HttpStatus.CONFLICT, "GOOGLE_ACCOUNT_LINK_REQUIRED",
                    "Unable to sign in with Google. Use your original sign-in method or contact support.");
        }

        if (user == null) {
            String unguessableHash = passwords.encode(UUID.randomUUID().toString());
            User created = User.registerGooglePatient(
                    claims.email(), unguessableHash, claims.fullName(), claims.subject());
            user = users.saveAndFlush(created);
            ensurePatientProfile(user);
            auditLogs.recordSuccess(user.getId(), user.getRole(), AuditLogService.ACTION_USER_REGISTERED,
                    AuditLogService.ENTITY_USER, user.getId(),
                    "user:" + user.getId() + ":GOOGLE_REGISTERED", null);
        } else {
            // Serialize profile creation and recheck identity/status after acquiring the user lock.
            user = users.findLocked(user.getId()).orElseThrow(this::invalidCredentials);
            validateGoogleAccount(user);
            if (!claims.subject().equals(user.getGoogleSub())) {
                throw googleAccountMismatch();
            }
            ensurePatientProfile(user);
        }

        if (users.recordLoginIfActive(user.getId(), clock.instant(), UserStatus.ACTIVE) != 1) {
            throw invalidCredentials();
        }
        user = users.findById(user.getId()).orElseThrow(this::invalidCredentials);
        validateGoogleAccount(user);
        return new LoginResponse(tokens.issue(user), "Bearer", JwtConfig.ACCESS_TOKEN_LIFETIME.toSeconds(),
                UserResponse.from(user));
    }

    private void validateGoogleAccount(User user) {
        if (user.getRole() != Role.PATIENT) {
            throw new AuthApiException(HttpStatus.FORBIDDEN, "GOOGLE_LOGIN_NOT_ALLOWED",
                    "Google sign-in is only available for patient accounts.");
        }
        if (user.getStatus() != UserStatus.ACTIVE) {
            throw invalidCredentials();
        }
    }

    private AuthApiException googleAccountMismatch() {
        return new AuthApiException(HttpStatus.CONFLICT, "GOOGLE_ACCOUNT_MISMATCH",
                "Unable to sign in with Google. Use your original sign-in method or contact support.");
    }

    private void ensurePatientProfile(User user) {
        if (!patients.existsByUserId(user.getId())) {
            String code = "PT-G-" + user.getId();
            patients.saveAndFlush(new Patient(user, code, user.getFullName(), null, null,
                    user.getPhone(), user.getAddress(), true));
        }
    }

    private AuthApiException duplicateEmail() {
        return new AuthApiException(HttpStatus.CONFLICT, "EMAIL_ALREADY_EXISTS", "Email is already registered.");
    }

    private AuthApiException invalidCredentials() {
        return new AuthApiException(HttpStatus.UNAUTHORIZED, "INVALID_CREDENTIALS", "Invalid email or password.");
    }
}
