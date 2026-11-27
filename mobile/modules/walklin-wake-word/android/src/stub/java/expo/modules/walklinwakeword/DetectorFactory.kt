package expo.modules.walklinwakeword

import android.content.res.AssetManager

internal fun engineAvailable() = false
internal fun createDetector(@Suppress("UNUSED_PARAMETER") assets: AssetManager): WakeDetector =
  error("Sherpa-ONNX assets were not provisioned")
