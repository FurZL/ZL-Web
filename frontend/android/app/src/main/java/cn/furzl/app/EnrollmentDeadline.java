package cn.furzl.app;

import java.util.concurrent.TimeUnit;

/** 仅在选课窗口主线程使用，时间来自 elapsedRealtime，休眠也计入空闲时间。 */
final class EnrollmentDeadline {
    private static final long IDLE_MS = TimeUnit.MINUTES.toMillis(12);
    private long expires;

    EnrollmentDeadline(long now) {
        expires = now + IDLE_MS;
    }

    void recordInput(long now, boolean foreground) {
        // 延迟送达的输入不能重新激活已过期的窗口。
        if (foreground && now < expires) expires = now + IDLE_MS;
    }

    long remaining(long now) {
        return Math.max(0L, expires - now);
    }
}
