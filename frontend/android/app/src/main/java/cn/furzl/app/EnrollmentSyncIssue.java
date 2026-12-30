package cn.furzl.app;

import androidx.annotation.StringRes;

/** 进程之间只允许这些同步失败原因。校方页面、异常原文和账号均不进入提示或事件。 */
enum EnrollmentSyncIssue {
    SYNC_IDENTITY_INVALID(R.string.enroll_sync_invalid),
    SYNC_IDENTITY_CONFLICT(R.string.enroll_sync_conflict),
    SYNC_IDENTITY_CHANGED(R.string.enroll_sync_changed),
    SYNC_TERM_UNKNOWN(R.string.enroll_sync_no_term),
    SYNC_TERM_MISMATCH(R.string.enroll_sync_other_term),
    SYNC_RELOADED(R.string.enroll_sync_left),
    SYNC_CONTEXT(R.string.enroll_sync_context),
    SYNC_INIT(R.string.enroll_sync_init),
    SYNC_STATUS(R.string.enroll_sync_status_error),
    SYNC_ROUND(R.string.enroll_sync_round_error),
    SYNC_COLUMNS(R.string.enroll_sync_columns_error),
    SYNC_COUNTS(R.string.enroll_sync_counts_error),
    SYNC_RECORDS(R.string.enroll_sync_records_error),
    SYNC_SCRIPT(R.string.enroll_sync_script),
    SYNC_DATA(R.string.enroll_sync_data),
    SYNC_SIZE(R.string.enroll_sync_size),
    SYNC_PAGE(R.string.enroll_sync_page),
    SYNC_TIMEOUT(R.string.enroll_timeout),
    SYNC_EXPIRED(R.string.enroll_expired);

    @StringRes final int message;

    EnrollmentSyncIssue(@StringRes int message) { this.message = message; }

    static EnrollmentSyncIssue fromCode(String code) {
        for (EnrollmentSyncIssue issue : values()) if (issue.name().equals(code)) return issue;
        return SYNC_EXPIRED;
    }

    static EnrollmentSyncIssue fromObserver(String reason) {
        switch (reason) {
            case "invalid": return SYNC_IDENTITY_INVALID;
            case "conflict": return SYNC_IDENTITY_CONFLICT;
            case "account": return SYNC_IDENTITY_CHANGED;
            case "term": return SYNC_TERM_MISMATCH;
            case "context": return SYNC_CONTEXT;
            case "init": return SYNC_INIT;
            case "status": return SYNC_STATUS;
            case "round": return SYNC_ROUND;
            case "columns": return SYNC_COLUMNS;
            case "counts": return SYNC_COUNTS;
            case "records": return SYNC_RECORDS;
            default: return SYNC_SCRIPT;
        }
    }
}
