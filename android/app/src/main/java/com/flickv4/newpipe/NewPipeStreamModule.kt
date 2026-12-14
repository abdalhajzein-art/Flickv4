package com.flickv4.newpipe

import android.util.Log

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod

import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.localization.ContentCountry
import org.schabi.newpipe.extractor.localization.Localization

/**
 * Flick's YouTube engine on NewPipeExtractor (GPL-3.0) — the same core
 * the NewPipe app itself runs.
 *
 * `extractStreams(videoId)` resolves a gate-approved YouTube upload to
 * REAL direct media URLs (muxed MP4 rungs + an HLS master when the
 * stream is live) inside the library's own Java solver stack: no
 * playback WebView, no IFrame, no on-device JavaScript mint. The URLs
 * feed the app's ONE native ExoPlayer surface, so the watch-party room
 * clock, PiP, seek and failover contracts are untouched.
 *
 * Everything runs on a worker thread; the promise resolves from there
 * (RN promises are thread-safe).
 */
class NewPipeStreamModule(reactContext: ReactApplicationContext) :
    ReactContextBaseJavaModule(reactContext) {

    override fun getName(): String = "NewPipeStream"

    init {
        ensureInit()
    }

    @ReactMethod
    fun extractStreams(videoId: String, promise: Promise) {
        Thread {
            try {
                ensureInit()
                val clean = videoId.trim()
                if (!Regex("^[\\w-]{6,20}$").matches(clean)) {
                    promise.reject("EINVAL", "invalid YouTube video id")
                    return@Thread
                }
                val extractor = ServiceList.YouTube
                    .getStreamExtractor("https://www.youtube.com/watch?v=$clean")
                extractor.fetchPage()

                val out = Arguments.createMap()
                out.putString("streamType", extractor.streamType?.name)
                out.putString("name", extractor.name)
                out.putString("uploader", extractor.uploaderName)
                out.putDouble("durationSec", extractor.length.toDouble())

                // The client identity that produced the URLs — pass it to
                // the player so googlevideo sees one coherent client.
                val ua = downloader()?.lastPlayerUa
                if (!ua.isNullOrEmpty()) out.putString("ua", ua)

                // HLS master first when the upload is live (or the library
                // otherwise surfaced one): one URL, the whole ladder.
                val hls = try { extractor.hlsUrl } catch (t: Throwable) { null }
                if (!hls.isNullOrEmpty()) out.putString("hls", hls)

                val streams = Arguments.createArray()
                for (s in extractor.videoStreams) {
                    try {
                        if (!s.isUrl) continue
                        val st = Arguments.createMap()
                        st.putString("url", s.content)
                        st.putString("kind", "mp4")
                        st.putString("quality", s.resolution)
                        streams.pushMap(st)
                    } catch (t: Throwable) {
                        // Skip a broken rung, keep the healthy ones.
                    }
                }
                out.putArray("streams", streams)
                promise.resolve(out)
            } catch (t: Throwable) {
                Log.w(TAG, "extractStreams failed: ${t.message}")
                promise.reject(
                    "EXTRACT_FAILED",
                    t.message ?: t.javaClass.simpleName,
                    t
                )
            }
        }.start()
    }

    companion object {
        private const val TAG = "NewPipeStream"
        @Volatile private var initialized = false
        private val initLock = Any()

        @Volatile private var downloaderRef: NewPipeDownloader? = null

        fun downloader(): NewPipeDownloader? = downloaderRef

        fun ensureInit() {
            if (initialized) return
            synchronized(initLock) {
                if (initialized) return
                val d = NewPipeDownloader.getInstance()
                // Arabic-first locale: the extractor's search/consent
                // answers stay consistent with the app's language.
                NewPipe.init(d, Localization("ar", "SA"), ContentCountry("SA"))
                downloaderRef = d
                initialized = true
            }
        }
    }
}
