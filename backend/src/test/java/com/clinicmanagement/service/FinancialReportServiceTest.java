package com.clinicmanagement.service;

import static org.assertj.core.api.Assertions.assertThat;
import static org.mockito.Mockito.*;
import com.clinicmanagement.repository.FinancialRepository;
import com.clinicmanagement.repository.FinancialRepository.*;
import java.time.*;
import java.util.List;
import org.junit.jupiter.api.Test;
import org.springframework.mock.env.MockEnvironment;

class FinancialReportServiceTest {
    private final FinancialRepository db=mock(FinancialRepository.class);
    private final Instant now=Instant.parse("2026-12-04T18:00:00Z");
    private Receipt receipt(long id,Instant at,boolean mock) {return new Receipt(id,1L,1L,null,1L,mock?"MOCK":"PAYOS",Long.MAX_VALUE,"APPLIED",null,at,at,mock,null);}
    private FinancialReportService service(String profile) {var env=new MockEnvironment();env.setActiveProfiles(profile);return new FinancialReportService(db,Clock.fixed(now,ZoneOffset.UTC),env);}
    @Test void sumsBeyondBigintWithoutFloatingPointAndUsesVietnameseMidnight() {
        var midnight=Instant.parse("2026-12-04T17:00:00Z");
        when(db.allReceipts()).thenReturn(List.of(receipt(1,midnight,false),receipt(2,midnight.plusNanos(1000),false),receipt(3,midnight.minusNanos(1000),false)));
        var report=service("test").report(LocalDate.of(2026,12,5),LocalDate.of(2026,12,5));
        assertThat(report.summary().grossReceivedVnd()).isEqualTo("18446744073709551614");
        assertThat(report.summary().heldDepositVnd()).isEqualTo("27670116110564327421");
        assertThat(report.daily()).hasSize(1);assertThat(report.daily().getFirst().receivedVnd()).isEqualTo(report.summary().grossReceivedVnd());
    }
    @Test void productionExcludesMockAndDevelopmentIncludesSyntheticMoney() {
        when(db.allReceipts()).thenReturn(List.of(receipt(1,now,true)));
        assertThat(service("prod").report(null,null).summary().grossReceivedVnd()).isEqualTo("0");
        assertThat(service("qa").report(null,null).summary().grossReceivedVnd()).isEqualTo("9223372036854775807");
    }
    @Test void revenueGroupsByImmutableNameSnapshotAndIgnoresDrafts() {
        when(db.allBills()).thenReturn(List.of(
            new Bill(1,1,"a","ISSUED","SERVICE",7,"Original name",100,false,now,now,1,null,1L),
            new Bill(2,2,"b","ISSUED","SERVICE",7,"Renamed service",200,false,now,now,1,null,1L),
            new Bill(3,3,"c","DRAFT","SERVICE",7,"Ignored draft",900,false,null,now,0,null,1L)));
        var report=service("test").report(null,null);
        assertThat(report.summary().serviceRevenueVnd()).isEqualTo("300");assertThat(report.summary().outstandingVnd()).isEqualTo("300");
        assertThat(report.byService()).extracting(x->x.serviceName()).containsExactly("Original name","Renamed service");
    }
}
