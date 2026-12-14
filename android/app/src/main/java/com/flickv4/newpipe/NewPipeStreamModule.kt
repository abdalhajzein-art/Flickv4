package com.flickv4.newpipe

import android.util.Log

import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReactContextBaseJavaModule
import com.facebook.react.bridge.ReactMethod
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap

import org.schabi.newpipe.extractor.InfoItem
import org.schabi.newpipe.extractor.NewPipe
import org.schabi.newpipe.extractor.ServiceList
import org.schabi.newpipe.extractor.kiosk.KioskInfo
import org.schabi.newpipe.extractor.localization.ContentCountry
import org.schabi.newpipe.extractor.localization.Localization
import org.schabi.newpipe.extractor.search.SearchInfo
import org.schabi.newpipe.extractor.stream.StreamInfo
import org.schabi.newpipe.extractor.stream.StreamInfoItem
import org.schabi.newpipe.extractor.stream.StreamType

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
 * v4.5.0 adds DISCOVERY on the same engine — `search(query)`,
 * `trending()` and `related(videoId)` — so the YouTube tab and the
 * in-room picker browse YouTube from the viewer's own IP with the same
 * extractor the NewPipe app ships, no third-party proxy involved.
 * v4.5.1: trending goes through the kiosk list by id (the old
 * `KioskInfo.getInfo(service, "Trending")` call treated the id as a
 * URL and always failed); the JS layer still keeps a suggestions
 * fallback for as long as YouTube gates the anonymous trending feed.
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

    // ---------------------------------------------------------- discovery

    /**
     * One StreamInfoItem → the compact row shape the JS side consumes:
     * { videoId, title, channel, durationSec, thumbnailUrl, viewCount, live }.
     */
    private fun streamItemToMap(item: InfoItem): WritableMap? {
        if (item !is StreamInfoItem) return null
        return try {
            val url = item.url ?: return null
            // Normalize every row to the raw videoId — the JS layer keys
            // thumbnails, room identities and links off it.
            val videoId = try {
                ServiceList.YouTube.getStreamLHFactory().fromUrl(url).id
            } catch (t: Throwable) {
                null
            }
            if (videoId.isNullOrEmpty()) return null
            val row = Arguments.createMap()
            row.putString("videoId", videoId)
            row.putString("title", item.name ?: "")
            row.putString("channel", item.uploaderName ?: "")
            row.putDouble("durationSec", item.duration.toDouble())
            // 0.27.x dropped the single-URL thumbnail getter — pick the
            // tallest of the item's Images for the card art.
            val thumb = item.thumbnails.maxByOrNull { it.height }?.url
            row.putString("thumbnailUrl", thumb ?: "")
            if (item.viewCount >= 0) row.putDouble("viewCount", item.viewCount.toDouble())
            row.putBoolean("live", item.streamType == StreamType.LIVE_STREAM)
            row
        } catch (t: Throwable) {
            null // A broken row never sinks the whole page.
        }
    }

    private fun itemsToArray(items: List<InfoItem>): WritableArray {
        val out = Arguments.createArray()
        for (item in items) {
            val row = streamItemToMap(item)
            if (row != null) out.pushMap(row)
        }
        return out
    }

    /** Resolve a query to video rows on the worker thread (search lane). */
    @ReactMethod
    fun search(query: String, promise: Promise) {
        Thread {
            try {
                ensureInit()
                val clean = query.trim()
                if (clean.length < 2) {
                    promise.reject("EINVAL", "query too short")
                    return@Thread
                }
                // The default query handler ("all" content filter) is the
                // same call the NewPipe app's search box makes; non-video
                // rows (channels, playlists) are dropped by the mapper.
                val handler = ServiceList.YouTube.getSearchQHFactory()
                    .fromQuery(clean)
                val info = SearchInfo.getInfo(ServiceList.YouTube, handler)
                promise.resolve(itemsToArray(info.relatedItems))
            } catch (t: Throwable) {
                Log.w(TAG, "search failed: ${t.message}")
                promise.reject(
                    "SEARCH_FAILED",
                    t.message ?: t.javaClass.simpleName,
                    t
                )
            }
        }.start()
    }

    /** YouTube's Trending kiosk (the tab's default suggestions feed). */
    @ReactMethod
    fun trending(promise: Promise) {
        Thread {
            try {
                ensureInit()
                // v0.27.1: `KioskInfo.getInfo(service, url)` expects a kiosk
                // URL — passing the id "Trending" there throws "Could not find
                // a kiosk that fits to the url". The id path goes through the
                // service's kiosk list (exactly how the NewPipe app opens
                // Trending), then KioskInfo wraps the fetched extractor.
                val kiosk = ServiceList.YouTube.kioskList
                    .getExtractorById("Trending", null)
                kiosk.fetchPage()
                val info = KioskInfo.getInfo(kiosk)
                promise.resolve(itemsToArray(info.relatedItems))
            } catch (t: Throwable) {
                Log.w(TAG, "trending failed: ${t.message}")
                promise.reject(
                    "TRENDING_FAILED",
                    t.message ?: t.javaClass.simpleName,
                    t
                )
            }
        }.start()
    }

    /** A video's recommendations (the picker's "more like this" lane). */
    @ReactMethod
    fun related(videoId: String, promise: Promise) {
        Thread {
            try {
                ensureInit()
                val clean = videoId.trim()
                if (!Regex("^[\\w-]{6,20}$").matches(clean)) {
                    promise.reject("EINVAL", "invalid YouTube video id")
                    return@Thread
                }
                // The library has no dedicated "related" endpoint: a full
                // StreamInfo (same object extractStreams builds) carries the
                // recommendations — the exact call the NewPipe app itself
                // uses to list them under the video.
                val info = StreamInfo.getInfo(
                    ServiceList.YouTube,
                    "https://www.youtube.com/watch?v=$clean"
                )
                promise.resolve(itemsToArray(info.relatedItems))
            } catch (t: Throwable) {
                Log.w(TAG, "related failed: ${t.message}")
                promise.reject(
                    "RELATED_FAILED",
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
