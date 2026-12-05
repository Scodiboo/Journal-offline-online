# Keep JavaScript interface methods on OjtAndroidBridge
-keepclassmembers class com.ojt.journal.OjtAndroidBridge {
    @android.webkit.JavascriptInterface <methods>;
}
