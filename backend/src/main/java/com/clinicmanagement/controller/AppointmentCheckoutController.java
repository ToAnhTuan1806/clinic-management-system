package com.clinicmanagement.controller;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.security.AuthenticatedUser;
import com.clinicmanagement.service.AppointmentCheckoutService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Positive;
import java.net.URI;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1/appointment-checkouts")
public class AppointmentCheckoutController {
    private final AppointmentCheckoutService checkouts;
    public AppointmentCheckoutController(AppointmentCheckoutService c) { checkouts=c; }
    @PostMapping public ResponseEntity<ApiResponse<AppointmentCheckoutResponse>> create(@AuthenticationPrincipal AuthenticatedUser actor,@Valid @RequestBody AppointmentCheckoutRequest request) {
        var r=checkouts.checkout(actor,request);var body=new ApiResponse<>(r.checkout());
        return r.replayed()?ResponseEntity.ok(body):ResponseEntity.created(URI.create("/api/v1/appointment-checkouts/"+r.checkout().appointmentId())).body(body);
    }
    @GetMapping("/{id}") public ApiResponse<AppointmentCheckoutResponse> get(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive Long id) {
        return new ApiResponse<>(checkouts.get(actor,id));
    }
}
