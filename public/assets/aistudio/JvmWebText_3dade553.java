package com.duelcomm.dc_olt.plant.ui;

import com.google.android.gms.common.internal.ImagesContract;
import com.google.common.net.HttpHeaders;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URLConnection;
import kotlin.Metadata;
import kotlin.Result;
import kotlin.ResultKt;
import kotlin.io.ByteStreamsKt;
import kotlin.io.CloseableKt;
import kotlin.jvm.internal.Intrinsics;
import kotlin.text.StringsKt;

/* compiled from: JvmWebText.kt */
@Metadata(d1 = {"\u0000\u001a\n\u0002\u0018\u0002\n\u0002\u0010\u0000\n\u0002\b\u0003\n\u0002\u0010\u000e\n\u0002\b\u0002\n\u0002\u0018\u0002\n\u0000\bÁ\u0002\u0018\u00002\u00020\u0001B\t\b\u0002¢\u0006\u0004\b\u0002\u0010\u0003J\u0010\u0010\u0004\u001a\u0004\u0018\u00010\u00052\u0006\u0010\u0006\u001a\u00020\u0005Ê\u0001\f\b\b\u0012\b\b\t\u0012\u0004\b\u0003\u0010\u0002¨\u0006\u0007"}, d2 = {"Lcom/duelcomm/dc_olt/plant/ui/JvmWebText;", "", "<init>", "()V", "get", "", ImagesContract.URL, "DC OLT:ftth", "Landroidx/compose/runtime/internal/StabilityInferred;", "parameters"}, k = 1, mv = {2, 4, 0}, xi = 48)
/* loaded from: classes4.dex */
public final class JvmWebText {
    public static final int $stable = 0;
    public static final JvmWebText INSTANCE = new JvmWebText();

    private JvmWebText() {
    }

    public final String get(String url) {
        Object m9927constructorimpl;
        String decodeToString;
        Intrinsics.checkNotNullParameter(url, "url");
        try {
            Result.Companion companion = Result.INSTANCE;
            JvmWebText jvmWebText = this;
            URLConnection openConnection = new URI(url).toURL().openConnection();
            Intrinsics.checkNotNull(openConnection, "null cannot be cast to non-null type java.net.HttpURLConnection");
            HttpURLConnection httpURLConnection = (HttpURLConnection) openConnection;
            httpURLConnection.setConnectTimeout(10000);
            httpURLConnection.setReadTimeout(15000);
            httpURLConnection.setRequestProperty(HttpHeaders.USER_AGENT, "NexOLT FTTH map");
            httpURLConnection.setRequestProperty(HttpHeaders.ACCEPT_LANGUAGE, "en");
            try {
                if (httpURLConnection.getResponseCode() != 200) {
                    decodeToString = null;
                } else {
                    InputStream inputStream = httpURLConnection.getInputStream();
                    try {
                        InputStream inputStream2 = inputStream;
                        Intrinsics.checkNotNull(inputStream2);
                        decodeToString = StringsKt.decodeToString(ByteStreamsKt.readBytes(inputStream2));
                        CloseableKt.closeFinally(inputStream, null);
                    } finally {
                    }
                }
                httpURLConnection.disconnect();
                m9927constructorimpl = Result.m9927constructorimpl(decodeToString);
            } catch (Throwable th) {
                httpURLConnection.disconnect();
                throw th;
            }
        } catch (Throwable th2) {
            Result.Companion companion2 = Result.INSTANCE;
            m9927constructorimpl = Result.m9927constructorimpl(ResultKt.createFailure(th2));
        }
        return (String) (Result.m9933isFailureimpl(m9927constructorimpl) ? null : m9927constructorimpl);
    }
}
