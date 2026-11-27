package expo.modules.walklinwakeword

import android.content.res.AssetManager
import android.os.Build
import com.k2fsa.sherpa.onnx.KeywordSpotter
import com.k2fsa.sherpa.onnx.KeywordSpotterConfig
import com.k2fsa.sherpa.onnx.OnlineModelConfig
import com.k2fsa.sherpa.onnx.OnlineTransducerModelConfig

internal fun engineAvailable() = Build.SUPPORTED_ABIS.any {
  it in setOf("arm64-v8a", "armeabi-v7a", "x86_64", "x86")
}

internal fun createDetector(assets: AssetManager): WakeDetector {
  val model = OnlineModelConfig(
    transducer = OnlineTransducerModelConfig(
      encoder = "walklin-kws/encoder.onnx",
      decoder = "walklin-kws/decoder.onnx",
      joiner = "walklin-kws/joiner.onnx",
    ),
    tokens = "walklin-kws/tokens.txt",
    numThreads = 1,
    modelType = "zipformer2",
  )
  val detector = KeywordSpotter(assets, KeywordSpotterConfig(
    modelConfig = model, keywordsFile = "walklin-kws/keywords.txt",
  ))
  val stream = try {
    detector.createStream()
  } catch (error: Throwable) {
    detector.release()
    throw error
  }
  return object : WakeDetector {
    override fun accept(samples: FloatArray): Boolean {
      stream.acceptWaveform(samples, 16000)
      while (detector.isReady(stream)) {
        detector.decode(stream)
        if (detector.getResult(stream).keyword == "HEY_WALKLIN") return true
      }
      return false
    }

    override fun close() {
      try { stream.release() } finally { detector.release() }
    }
  }
}
