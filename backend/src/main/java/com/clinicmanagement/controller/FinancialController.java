package com.clinicmanagement.controller;

import com.clinicmanagement.dto.*;
import com.clinicmanagement.security.AuthenticatedUser;
import com.clinicmanagement.service.FinancialService;
import jakarta.validation.Valid;
import jakarta.validation.constraints.Positive;
import java.net.URI;
import java.util.List;
import org.springframework.http.ResponseEntity;
import org.springframework.security.core.annotation.AuthenticationPrincipal;
import org.springframework.web.bind.annotation.*;

@RestController
@RequestMapping("/api/v1")
public class FinancialController {
    private final FinancialService finances;
    public FinancialController(FinancialService f) {finances=f;}
    @GetMapping("/appointments/{id}/cancellation-preview") public ApiResponse<CancellationPreviewResponse> preview(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestParam(required=false) String cancellationType) {return new ApiResponse<>(finances.preview(actor,id,cancellationType));}
    @GetMapping("/appointments/{id}/refunds") public ApiResponse<List<RefundResponse>> appointmentRefunds(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(finances.appointmentRefunds(actor,id));}
    @GetMapping("/refunds/{id}") public ApiResponse<RefundResponse> refund(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(finances.refund(actor,id));}
    @GetMapping("/refunds") public ApiResponse<PageResponse<RefundResponse>> refunds(@AuthenticationPrincipal AuthenticatedUser actor,@RequestParam(required=false) String status,@RequestParam(required=false) Long appointmentId,@RequestParam(defaultValue="0") int page,@RequestParam(defaultValue="20") int size) {return new ApiResponse<>(finances.refunds(actor,status,appointmentId,page,size));}
    @PostMapping("/receipts/{id}/refunds") public ResponseEntity<ApiResponse<RefundResponse>> refund(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestBody @Valid FinancialRequests.ManualRefund request) {var r=finances.requestRefund(actor,id,request);return created(r,"/api/v1/refunds/"+r.value().id());}
    @PostMapping("/refunds/{id}/approval") public ApiResponse<RefundResponse> approve(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestBody @Valid FinancialRequests.Version request) {return new ApiResponse<>(finances.approve(actor,id,request.expectedVersion()));}
    @PostMapping("/refunds/{id}/review") public ApiResponse<RefundResponse> review(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestBody @Valid FinancialRequests.Review request) {return new ApiResponse<>(finances.review(actor,id,request));}
    @PostMapping("/refunds/{id}/completion") public ApiResponse<RefundResponse> complete(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestBody @Valid FinancialRequests.Completion request) {return new ApiResponse<>(finances.complete(actor,id,request));}
    @GetMapping("/appointments/{id}/bill") public ApiResponse<BillResponse> appointmentBill(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(finances.appointmentBill(actor,id));}
    @PostMapping("/appointments/{id}/bill") public ResponseEntity<ApiResponse<BillResponse>> bill(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestBody @Valid FinancialRequests.Key request) {var r=finances.createBill(actor,id,request);return created(r,"/api/v1/bills/"+r.value().id());}
    @PostMapping("/appointments/{id}/bill/issuance") public ApiResponse<BillResponse> issue(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestBody @Valid FinancialRequests.Version request) {return new ApiResponse<>(finances.issueBill(actor,id,request.expectedVersion()));}
    @GetMapping("/bills/{id}") public ApiResponse<BillResponse> bill(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(finances.bill(actor,id));}
    @GetMapping("/bills") public ApiResponse<PageResponse<BillResponse>> bills(@AuthenticationPrincipal AuthenticatedUser actor,@RequestParam(required=false) String status,@RequestParam(required=false) String settlementStatus,@RequestParam(required=false) Long appointmentId,@RequestParam(defaultValue="0") int page,@RequestParam(defaultValue="20") int size) {return new ApiResponse<>(finances.bills(actor,status,settlementStatus,appointmentId,page,size));}
    @GetMapping("/bills/{id}/receipts") public ApiResponse<List<ReceiptResponse>> receipts(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(finances.billReceipts(actor,id));}
    @GetMapping("/receipts/{id}") public ApiResponse<ReceiptResponse> receipt(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(finances.receipt(actor,id));}
    @GetMapping("/receipts/{id}/refund-eligibility") public ApiResponse<RefundEligibilityResponse> refundEligibility(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id) {return new ApiResponse<>(finances.refundEligibility(id));}
    @PostMapping("/bills/{id}/receipts") public ResponseEntity<ApiResponse<ReceiptResponse>> collect(@AuthenticationPrincipal AuthenticatedUser actor,@PathVariable @Positive long id,@RequestBody @Valid FinancialRequests.ManualReceipt request) {var r=finances.collect(actor,id,request);return created(r,"/api/v1/receipts/"+r.value().id());}
    private static <T> ResponseEntity<ApiResponse<T>> created(FinancialService.Created<T> r,String location) {return r.replayed()?ResponseEntity.ok(new ApiResponse<>(r.value())):ResponseEntity.created(URI.create(location)).body(new ApiResponse<>(r.value()));}
}
