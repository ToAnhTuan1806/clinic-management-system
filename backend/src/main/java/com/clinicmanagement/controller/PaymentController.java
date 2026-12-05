package com.clinicmanagement.controller;
import com.clinicmanagement.dto.*;
import com.clinicmanagement.security.AuthenticatedUser;
import com.clinicmanagement.service.PaymentService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Positive;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class PaymentController {
    private final PaymentService payments;
    public PaymentController(PaymentService payments) {this.payments=payments;}
    @GetMapping("/appointments/{id}/payment") public ApiResponse<PaymentResponse> appointment(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(payments.byAppointment(actor,id));}
    @GetMapping("/payments/{id}") public ApiResponse<PaymentResponse> get(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(payments.get(actor,id));}
    @GetMapping("/payments") public ApiResponse<PageResponse<PaymentResponse>> list(@AuthenticationPrincipal AuthenticatedUser actor,@RequestParam(required=false) String status,@RequestParam(required=false) Long appointmentId,@RequestParam(defaultValue="0") int page,@RequestParam(defaultValue="20") int size) {return new ApiResponse<>(payments.list(actor,status,appointmentId,page,size));}
    @PostMapping("/payments/{id}/reconciliation") public ResponseEntity<ApiResponse<java.util.Map<String,Object>>> reconcile(@PathVariable @Positive long id,@RequestBody @Valid PaymentReconciliationRequest request) {return ResponseEntity.accepted().body(new ApiResponse<>(payments.reconcile(id,request.expectedVersion())));}
    @GetMapping("/payment-reconciliation") public ApiResponse<PageResponse<java.util.Map<String,Object>>> queue(@RequestParam(defaultValue="0") int page,@RequestParam(defaultValue="20") int size) {return new ApiResponse<>(payments.queue(page,size));}
}
