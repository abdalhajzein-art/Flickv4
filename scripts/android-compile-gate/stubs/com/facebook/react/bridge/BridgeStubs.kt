// Minimal RN bridge surface for offline compile checks — the exact
// signatures the NewPipe Kotlin sources use. Compiling the real module
// files against these stubs + the REAL NewPipeExtractor jar catches
// "unresolved reference" breakage BEFORE the 8-minute CI APK build.
// (The real Android build replaces these with react-android AARs.)
package com.facebook.react.bridge

class ReactApplicationContext

abstract class ReactContextBaseJavaModule(val reactApplicationContext: ReactApplicationContext) : NativeModule {
    abstract fun getName(): String
}

annotation class ReactMethod

interface NativeModule

interface Promise {
    fun resolve(value: Any?)
    fun reject(code: String, message: String?)
    fun reject(code: String, message: String?, throwable: Throwable?)
}

object Arguments {
    fun createMap(): WritableMap = throw UnsupportedOperationException("stub")
    fun createArray(): WritableArray = throw UnsupportedOperationException("stub")
}

interface WritableMap {
    fun putString(key: String, value: String?)
    fun putDouble(key: String, value: Double)
    fun putBoolean(key: String, value: Boolean)
    fun putArray(key: String, value: WritableArray?)
}

interface WritableArray {
    fun pushMap(map: WritableMap)
}
