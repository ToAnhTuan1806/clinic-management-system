package com.clinicmanagement;
import com.clinicmanagement.repository.AppointmentRepository;
import com.clinicmanagement.service.*;
import java.time.*;
import java.util.List;
import org.junit.jupiter.api.Test;
import static org.mockito.Mockito.*;
import static org.mockito.ArgumentMatchers.*;
import static org.assertj.core.api.Assertions.*;
class HoldExpirationSchedulerTest {
    @Test void failedRowDoesNotPreventFollowingRowsAndBatchIsBounded() {
        var a=mock(AppointmentRepository.class);var e=mock(HoldExpirationService.class);var clock=Clock.systemUTC();
        when(a.findExpiredHolds(any(),any())).thenReturn(List.of(1L,2L));
        when(e.expire(1L)).thenThrow(new IllegalStateException("synthetic sensitive marker"));
        new HoldExpirationScheduler(a,e,clock,2).expireBatch();verify(e).expire(2L);
        verify(a).findExpiredHolds(any(),argThat(p -> p.getPageSize()==2));
    }
    @Test void invalidBatchSizeFailsClosed() {
        for(int n:new int[]{0,-1,501}) assertThatThrownBy(() -> new HoldExpirationScheduler(mock(AppointmentRepository.class),mock(HoldExpirationService.class),Clock.systemUTC(),n)).isInstanceOf(IllegalStateException.class);
    }
}
