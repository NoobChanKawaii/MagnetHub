package app.magnethub.unofficial;

import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import com.getcapacitor.Bridge;
import com.getcapacitor.BridgeWebViewClient;

import java.io.ByteArrayInputStream;

/**
 * アプリ本体の画面の通信を NetworkPolicy の許可先だけに絞る（外部AI・解析などへは画面から一切出さない）。
 * 画面遷移（元投稿を開く等）は Capacitor 既定どおり外部ブラウザ／公式アプリへ渡す。
 */
public class GuardedWebViewClient extends BridgeWebViewClient {
    public GuardedWebViewClient(Bridge bridge) { super(bridge); }

    @Override
    public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
        if (!NetworkPolicy.isAllowedAppRequest(request.getUrl().toString())) return blocked();
        return super.shouldInterceptRequest(view, request);
    }

    static WebResourceResponse blocked() {
        WebResourceResponse r = new WebResourceResponse("text/plain", "utf-8", new ByteArrayInputStream(new byte[0]));
        r.setStatusCodeAndReasonPhrase(403, "Blocked by MagnetHub");
        return r;
    }
}
