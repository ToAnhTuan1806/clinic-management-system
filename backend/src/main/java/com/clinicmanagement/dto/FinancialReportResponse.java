package com.clinicmanagement.dto;

import java.time.*;
import java.util.List;

public record FinancialReportResponse(LocalDate from,LocalDate to,String timezone,Instant asOf,Summary summary,
        List<Daily> daily,List<ByService> byService) {
    public record Summary(String grossReceivedVnd,String completedRefundVnd,String netCashFlowVnd,String heldDepositVnd,
            String pendingRefundVnd,String serviceRevenueVnd,String cancellationFeeVnd,String noShowFeeVnd,
            String outstandingVnd,String reconciliationVnd,long completedUnbilledCount) { }
    public record Daily(LocalDate date,String receivedVnd,String refundedVnd,String netCashFlowVnd,String serviceRevenueVnd) { }
    public record ByService(String medicalServiceId,String serviceName,String serviceRevenueVnd,long billCount) { }
}
