package com.flickv4.newpipe

import java.util.concurrent.TimeUnit

import okhttp3.OkHttpClient
import okhttp3.Request as OkRequest
import okhttp3.RequestBody
import okhttp3.RequestBody.Companion.toRequestBody

import org.schabi.newpipe.extractor.downloader.Downloader
import org.schabi.newpipe.extractor.downloader.Request
import org.schabi.newpipe.extractor.downloader.Response

/**
 * OkHttp-backed [Downloader] for NewPipeExtractor (GPL-3.0).
 *
 * The library supplies every header it wants (including the correct
 * per-client User-Agent) on each [Request]; this class only transports
 * them, mirroring NewPipe's own DownloaderImpl.
 *
 * The User-Agent seen on the last `/youtubei/v1/player` call is
 * remembered in [lastPlayerUa] so the player can present the same
 * client identity to the googlevideo CDN that produced the stream
 * URLs.
 */
class NewPipeDownloader private constructor() : Downloader() {

    private val client: OkHttpClient = OkHttpClient.Builder()
        .connectTimeout(10, TimeUnit.SECONDS)
        .readTimeout(20, TimeUnit.SECONDS)
        .writeTimeout(20, TimeUnit.SECONDS)
        .followRedirects(true)
        .followSslRedirects(true)
        .build()

    @Volatile
    var lastPlayerUa: String? = null
        private set

    override fun execute(request: Request): Response {
        val method = request.httpMethod()
        val body: RequestBody? = if (
            method.equals("GET", ignoreCase = true) ||
            method.equals("HEAD", ignoreCase = true)
        ) {
            null
        } else {
            request.dataToSend()?.toRequestBody(null)
        }

        val builder = OkRequest.Builder()
            .url(request.url())
            .method(method, body)

        request.headers().forEach { (name, values) ->
            for (value in values) {
                if (name.equals("User-Agent", ignoreCase = true)) {
                    // Keep a trace of the identity the player call carried.
                    if (request.url().contains("youtubei/v1/player")) {
                        lastPlayerUa = value
                    }
                }
                builder.addHeader(name, value)
            }
        }

        client.newCall(builder.build()).execute().use { response ->
            val bodyString = response.body?.string() ?: ""
            return Response(
                response.code,
                response.message,
                response.headers.toMultimap(),
                bodyString,
                response.request.url.toString()
            )
        }
    }

    companion object {
        @Volatile
        private var instance: NewPipeDownloader? = null

        fun getInstance(): NewPipeDownloader {
            if (instance == null) {
                synchronized(this) {
                    if (instance == null) {
                        instance = NewPipeDownloader()
                    }
                }
            }
            return requireNotNull(instance)
        }
    }
}
