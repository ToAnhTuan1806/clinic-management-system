package com.clinicmanagement.controller;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.security.AuthenticatedUser;
import com.clinicmanagement.service.MedicalServiceService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Positive;
import java.net.URI;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/medical-services")
public class MedicalServiceController {
    private final MedicalServiceService medicalServices;
    public MedicalServiceController(MedicalServiceService medicalServices) { this.medicalServices = medicalServices; }

    @GetMapping
    public ApiResponse<PageResponse<MedicalServiceResponse>> list(@AuthenticationPrincipal AuthenticatedUser viewer,
            @RequestParam(required = false) String q, @RequestParam(required = false) Long specialtyId, @RequestParam(required = false) Boolean isActive,
            @RequestParam(defaultValue = "0") int page, @RequestParam(defaultValue = "20") int size) {
        return new ApiResponse<>(medicalServices.list(viewer, q, specialtyId, isActive, page, size));
    }

    @GetMapping("/{id}")
    public ApiResponse<MedicalServiceResponse> get(@AuthenticationPrincipal AuthenticatedUser viewer, @PathVariable @Positive Long id) {
        return new ApiResponse<>(medicalServices.get(viewer, id));
    }

    @PostMapping
    public ResponseEntity<ApiResponse<MedicalServiceResponse>> create(@Valid @RequestBody MedicalServiceCreateRequest request) {
        MedicalServiceResponse created = medicalServices.create(request);
        return ResponseEntity.created(URI.create("/api/v1/medical-services/" + created.id())).body(new ApiResponse<>(created));
    }

    @PatchMapping("/{id}")
    public ApiResponse<MedicalServiceResponse> patch(@PathVariable @Positive Long id, @Valid @RequestBody MedicalServicePatchRequest request) {
        return new ApiResponse<>(medicalServices.patch(id, request));
    }
}
