# ZL-FUR Release R8 / ProGuard rules

# Capacitor Bridge & Custom Plugins (reflection-invoked @PluginMethod)
-keep class cn.furzl.app.AppIntegrityPlugin { *; }
-keep class cn.furzl.app.PasskeyPlugin { *; }
-keep class cn.furzl.app.SecureStoragePlugin { *; }
-keep class cn.furzl.app.AppCachePlugin { *; }
-keep class cn.furzl.app.OtaUpdatePlugin { *; }
-keep class cn.furzl.app.ScheduleImportPlugin { *; }
-keep class cn.furzl.app.SchoolEnrollmentPlugin { *; }
-keep class cn.furzl.app.SchoolSessionPlugin { *; }
-keep class cn.furzl.app.SchoolAcademicPlugin { *; }
-keep @com.getcapacitor.annotation.CapacitorPlugin class * { *; }
-keepclassmembers class * {
    @com.getcapacitor.annotation.PluginMethod <methods>;
}

# Bouncy Castle lightweight crypto on Android (suppress desktop JDK warnings)
-dontwarn javax.naming.**
-dontwarn javax.xml.**
-dontwarn java.lang.management.**
-dontwarn org.bouncycastle.jce.provider.**
-dontwarn org.bouncycastle.jcajce.**
-dontwarn org.bouncycastle.x509.**
-keep class org.bouncycastle.crypto.signers.MLDSASigner { *; }
-keep class org.bouncycastle.crypto.params.MLDSAPublicKeyParameters { *; }
-keep class org.bouncycastle.crypto.params.MLDSAParameters { *; }
-keep class org.bouncycastle.crypto.digests.SHA3Digest { *; }
-keep class org.bouncycastle.crypto.util.PublicKeyFactory { *; }
-keep class org.bouncycastle.asn1.nist.NISTObjectIdentifiers { *; }
