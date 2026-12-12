package app.magnethub.unofficial;

import android.content.Context;

import androidx.annotation.NonNull;
import androidx.work.ExistingPeriodicWorkPolicy;
import androidx.work.PeriodicWorkRequest;
import androidx.work.WorkManager;
import androidx.work.Worker;
import androidx.work.WorkerParameters;

import java.util.concurrent.TimeUnit;

/**
 * 約15分ごと（Android の最小間隔）に「要チェック」の印だけを残す。
 * 公式サイトの読み取りはログイン済み WebView が要るため、実際の収集はアプリが前面に来た時
 * （起動・復帰・30秒ごとの心拍）に行う。ここでは通信も個人情報の読み書きもしない。
 */
public class CollectCheckWorker extends Worker {
    static final String UNIQUE = "mh-collect-check";

    public CollectCheckWorker(@NonNull Context context, @NonNull WorkerParameters params) {
        super(context, params);
    }

    @NonNull
    @Override
    public Result doWork() {
        getApplicationContext().getSharedPreferences(CollectPlugin.PREFS, Context.MODE_PRIVATE)
            .edit().putBoolean(CollectPlugin.P_PENDING, true).apply();
        return Result.success();
    }

    static void schedule(Context context) {
        try {
            PeriodicWorkRequest req = new PeriodicWorkRequest.Builder(CollectCheckWorker.class, 15, TimeUnit.MINUTES).build();
            WorkManager.getInstance(context).enqueueUniquePeriodicWork(UNIQUE, ExistingPeriodicWorkPolicy.KEEP, req);
        } catch (Exception ignored) {
            // 定期の印が付けられなくても、起動・復帰時の収集は動く
        }
    }
}
