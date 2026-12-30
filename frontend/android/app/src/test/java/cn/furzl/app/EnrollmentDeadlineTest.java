package cn.furzl.app;

import static org.junit.Assert.assertEquals;
import java.util.concurrent.TimeUnit;
import org.junit.Test;

public class EnrollmentDeadlineTest {
    private static final long START = 123_456L;
    private static final long MINUTE = TimeUnit.MINUTES.toMillis(1);

    @Test public void browsingKeepsWorkingAcrossMultipleOriginalDeadlines() {
        EnrollmentDeadline timer = new EnrollmentDeadline(START);
        timer.recordInput(START + 11 * MINUTE, true);
        assertEquals(11 * MINUTE, timer.remaining(START + 12 * MINUTE));
        timer.recordInput(START + 22 * MINUTE, true);
        timer.recordInput(START + 33 * MINUTE, true);
        assertEquals(1L, timer.remaining(START + 45 * MINUTE - 1));
        assertEquals(0L, timer.remaining(START + 45 * MINUTE));
    }

    @Test public void pollingAndBackgroundDoNotExtendTheWindow() {
        EnrollmentDeadline timer = new EnrollmentDeadline(START);
        for (long t = 0; t < 12 * MINUTE; t += 750) {
            assertEquals(12 * MINUTE - t, timer.remaining(START + t));
            timer.recordInput(START + t, false);
        }
        assertEquals(0L, timer.remaining(START + 12 * MINUTE));
    }

    @Test public void delayedInputCannotReviveAnExpiredSession() {
        EnrollmentDeadline timer = new EnrollmentDeadline(START);
        timer.recordInput(START + 12 * MINUTE, true);
        timer.recordInput(START + 13 * MINUTE, true);
        assertEquals(0L, timer.remaining(START + 13 * MINUTE));
    }
}
