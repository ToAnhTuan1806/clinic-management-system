package com.clinicmanagement.controller;
import com.clinicmanagement.dto.*;
import com.clinicmanagement.service.FinancialReportService;
import java.time.LocalDate;
import org.springframework.web.bind.annotation.*;
@RestController
public class FinancialReportController {
    private final FinancialReportService reports;
    public FinancialReportController(FinancialReportService r) {reports=r;}
    @GetMapping("/api/v1/reports/financial") public ApiResponse<FinancialReportResponse> report(@RequestParam(required=false) LocalDate from,@RequestParam(required=false) LocalDate to) {return new ApiResponse<>(reports.report(from,to));}
}
