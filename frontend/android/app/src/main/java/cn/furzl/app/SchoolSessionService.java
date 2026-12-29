package cn.furzl.app;

import android.app.Service;
import android.content.Intent;
import android.os.Build;
import android.os.Bundle;
import android.os.IBinder;
import android.os.ResultReceiver;
import androidx.annotation.RequiresApi;
import androidx.core.content.IntentCompat;

/** 清理和状态查询始终在 :school 执行，无需唤起用户界面。 */
@RequiresApi(Build.VERSION_CODES.P)
public final class SchoolSessionService extends Service {
    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        ResultReceiver reply = intent == null ? null
            : IntentCompat.getParcelableExtra(intent, "reply", ResultReceiver.class);
        if (reply == null) {
            stopSelf(startId);
            return START_NOT_STICKY;
        }
        try {
            SchoolSession.prepare(this);
            SchoolSession.manage(intent.getAction(), intent.getStringExtra("owner"),
                intent.getBooleanExtra("remember", false), data -> respond(reply, data, startId));
        } catch (RuntimeException failure) {
            respond(reply, null, startId);
        }
        return START_NOT_STICKY;
    }

    private void respond(ResultReceiver reply, Bundle data, int startId) {
        reply.send(data == null ? 0 : 1, data);
        stopSelf(startId);
    }
}
