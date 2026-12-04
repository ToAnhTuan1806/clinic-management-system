package com.clinicmanagement.entity;

import jakarta.persistence.*;
import java.time.Instant;
import org.hibernate.annotations.JdbcTypeCode;
import org.hibernate.type.SqlTypes;

@Entity
@Table(name = "medical_services")
public class MedicalService {
    @Id @GeneratedValue(strategy = GenerationType.IDENTITY) private Long id;
    @Column(nullable = false, length = 32) private String code;
    @Column(nullable = false, length = 120) private String name;
    @ManyToOne(fetch = FetchType.LAZY, optional = false)
    @JoinColumn(name = "specialty_id", nullable = false) private Specialty specialty;
    @Column(name = "price_vnd", nullable = false) private Long priceVnd;
    @Column(name = "deposit_vnd", nullable = false) private Long depositVnd;
    @Column(name = "slot_minutes", nullable = false) private short slotMinutes;
    @Column(name = "is_active", nullable = false) private boolean active;
    @Version @Column(nullable = false) private Long version = 0L;
    @JdbcTypeCode(SqlTypes.TIMESTAMP)
    @Column(name = "created_at", nullable = false, updatable = false) private Instant createdAt;
    @JdbcTypeCode(SqlTypes.TIMESTAMP)
    @Column(name = "updated_at", nullable = false) private Instant updatedAt;

    protected MedicalService() { }
    public MedicalService(String code, String name, Specialty specialty, long price, long deposit, int slot, boolean active) {
        update(code, name, specialty, price, deposit, slot, active);
    }
    public void update(String code, String name, Specialty specialty, long price, long deposit, int slot, boolean active) {
        this.code = code; this.name = name; this.specialty = specialty;
        this.priceVnd = price; this.depositVnd = deposit; this.slotMinutes = (short) slot; this.active = active;
    }
    @PrePersist void created() { createdAt = Instant.now(); updatedAt = createdAt; }
    @PreUpdate void updated() { updatedAt = Instant.now(); }
    public Long getId() { return id; }
    public String getCode() { return code; }
    public String getName() { return name; }
    public Specialty getSpecialty() { return specialty; }
    public Long getPriceVnd() { return priceVnd; }
    public Long getDepositVnd() { return depositVnd; }
    public short getSlotMinutes() { return slotMinutes; }
    public boolean isActive() { return active; }
    public Long getVersion() { return version; }
}
