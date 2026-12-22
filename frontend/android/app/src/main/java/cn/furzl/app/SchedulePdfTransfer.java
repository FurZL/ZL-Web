package cn.furzl.app;

import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcel;
import android.os.ResultReceiver;
import android.os.SharedMemory;
import android.os.SystemClock;
import android.system.ErrnoException;
import android.system.OsConstants;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import androidx.annotation.RequiresApi;
import androidx.core.os.BundleCompat;
import java.io.ByteArrayInputStream;
import java.nio.ByteBuffer;
import java.util.HashMap;
import java.util.Map;
import java.util.concurrent.TimeUnit;

/**
 * 两个进程只在本人确认导出后传递本次 PDF。Intent 不携带大文件，
 * 通过只读共享内存交接，主窗口凭本次 id 获取一次。不落盘，不经插件日志。
 */
@RequiresApi(Build.VERSION_CODES.P)
final class SchedulePdfTransfer {
    static final int MAX_BYTES = 10 * 1024 * 1024;
    static final String RECEIVER = "schoolPdfReceiver";
    private static final String URL = "https://app.furzl.cn/_schedule/export.pdf";
    private static final long LIFETIME = TimeUnit.SECONDS.toMillis(30);
    private final Handler main = new Handler(Looper.getMainLooper());
    private String active;
    private byte[] pending;
    private long availableUntil;

    // ResultReceiver 的回调 Bundle 按系统类加载器解包。只传系统类型，避免把匿名子类名带入另一进程。
    private static ResultReceiver remote(ResultReceiver receiver) {
        Parcel parcel = Parcel.obtain();
        try {
            receiver.writeToParcel(parcel, 0);
            parcel.setDataPosition(0);
            return ResultReceiver.CREATOR.createFromParcel(parcel);
        } finally {
            parcel.recycle();
        }
    }

    static void send(ResultReceiver to, byte[] bytes, ResultReceiver reply) throws ErrnoException {
        try (SharedMemory shared = SharedMemory.create("schedule", bytes.length)) {
            ByteBuffer buffer = shared.mapReadWrite();
            try {
                buffer.put(bytes);
            } finally {
                SharedMemory.unmap(buffer);
            }
            if (!shared.setProtect(OsConstants.PROT_READ)) throw new IllegalStateException();
            Bundle data = new Bundle();
            data.putParcelable("file", shared);
            data.putParcelable("reply", remote(reply));
            to.send(0, data);
        }
    }

    synchronized ResultReceiver begin(String id) {
        clear();
        active = id;
        return remote(new ResultReceiver(main) {
            @Override protected void onReceiveResult(int code, Bundle data) {
                boolean received = false;
                ResultReceiver reply = null;
                try (SharedMemory memory = BundleCompat.getParcelable(data, "file", SharedMemory.class)) {
                    reply = BundleCompat.getParcelable(data, "reply", ResultReceiver.class);
                    if (reply != null && memory != null) received = receive(id, memory);
                } catch (ErrnoException | RuntimeException invalid) {
                    expire(id);
                }
                if (reply != null) reply.send(received ? 1 : 0, null);
            }
        });
    }

    private synchronized boolean receive(String id, SharedMemory memory) throws ErrnoException {
        if (!id.equals(active) || pending != null || memory.getSize() < 10 || memory.getSize() > MAX_BYTES) return false;
        ByteBuffer buffer = memory.mapReadOnly();
        byte[] bytes = new byte[memory.getSize()];
        try {
            buffer.get(bytes);
        } finally {
            SharedMemory.unmap(buffer);
        }
        if (bytes[0] != '%' || bytes[1] != 'P' || bytes[2] != 'D' || bytes[3] != 'F' || bytes[4] != '-') return false;
        pending = bytes;
        main.postDelayed(() -> expire(id), LIFETIME);
        return true;
    }

    private synchronized void expire(String id) {
        if (id.equals(active)) clear();
    }

    synchronized boolean publish(String id) {
        if (!id.equals(active) || pending == null) return false;
        availableUntil = SystemClock.elapsedRealtime() + LIFETIME;
        return true;
    }

    synchronized void clear() {
        active = null;
        pending = null;
        availableUntil = 0;
    }

    // 该 URL 仅由小站主窗口在本机处理。错误、过期及重复请求同样不能走网络。
    synchronized WebResourceResponse intercept(WebResourceRequest request) {
        if (!URL.equals(request.getUrl().toString())) return null;
        String id = null;
        for (Map.Entry<String, String> header : request.getRequestHeaders().entrySet()) {
            if ("X-Schedule-Import".equalsIgnoreCase(header.getKey())) id = header.getValue();
        }
        Map<String, String> headers = new HashMap<>();
        headers.put("Cache-Control", "no-store");
        headers.put("X-Content-Type-Options", "nosniff");
        if (!request.isForMainFrame() && "GET".equals(request.getMethod()) && pending != null
            && active.equals(id) && availableUntil > SystemClock.elapsedRealtime()) {
            ByteArrayInputStream stream = new ByteArrayInputStream(pending);
            clear();
            return new WebResourceResponse("application/pdf", null, 200, "OK", headers, stream);
        }
        return new WebResourceResponse("text/plain", "UTF-8", 404, "Not Found", headers, null);
    }
}
