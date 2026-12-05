package com.clinicmanagement.repository;

import com.clinicmanagement.entity.MedicalService;
import jakarta.persistence.LockModeType;
import java.util.Optional;
import org.springframework.data.jpa.repository.*;
import org.springframework.data.repository.query.Param;

public interface MedicalServiceRepository extends JpaRepository<MedicalService,Long>, JpaSpecificationExecutor<MedicalService> {
    boolean existsByCodeAndIdNot(String code, Long excluded);
    boolean existsBySpecialtyIdAndActiveTrue(Long id);
    @Query("select m.specialty.id from MedicalService m where m.id=:id")
    Optional<Long> findSpecialtyId(@Param("id") Long id);
    @Lock(LockModeType.PESSIMISTIC_WRITE)
    @Query("select m from MedicalService m where m.id=:id")
    Optional<MedicalService> findLocked(@Param("id") Long id);
}
