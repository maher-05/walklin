package expo.modules.walklinwakeword

import android.Manifest
import android.content.pm.PackageManager
import android.media.AudioFormat
import android.media.AudioRecord
import android.media.MediaRecorder
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

internal interface WakeDetector : AutoCloseable {
  fun accept(samples: FloatArray): Boolean
}

class WalklinWakeWordModule : Module() {
  private class Run(val id: String) {
    @Volatile var cancelled = false
    @Volatile var releaseFailed = false
    lateinit var thread: Thread
  }

  private val lock = Any()
  private var current: Run? = null
  @Volatile private var foreground = true

  override fun definition() = ModuleDefinition {
    Name("WalklinWakeWord")
    Events("onWakeState")

    Function("isAvailable") { engineAvailable() }

    AsyncFunction("start") { id: String ->
      check(engineAvailable())
      check(foreground && appContext.currentActivity?.hasWindowFocus() == true)
      synchronized(lock) {
        if (current?.id != id) {
          check(current == null)
          val run = Run(id)
          run.thread = Thread({ listen(run) }, "Walklin wake detector")
          current = run
          try {
            run.thread.start()
          } catch (error: RuntimeException) {
            current = null
            throw error
          }
        }
        Unit
      }
    }

    AsyncFunction("stop") { id: String ->
      val run = synchronized(lock) { current?.takeIf { it.id == id }?.also { it.cancelled = true } }
      if (run != null) {
        run.thread.join(5000)
        check(!run.thread.isAlive && !run.releaseFailed) { "Wake microphone release pending" }
      }
      Unit
    }

    OnActivityEntersForeground { foreground = true }
    OnActivityEntersBackground { suspendListening() }
    OnActivityDestroys { suspendListening() }
    OnDestroy { suspendListening() }
  }

  private fun suspendListening() {
    foreground = false
    synchronized(lock) { current?.cancelled = true }
  }

  private fun emit(run: Run, kind: String, code: String? = null) {
    val event = mutableMapOf("runId" to run.id, "kind" to kind)
    if (code != null) event["code"] = code
    sendEvent("onWakeState", event)
  }

  private fun listen(run: Run) {
    var audio: AudioRecord? = null
    var detector: WakeDetector? = null
    var detected = false
    var failure: String? = null
    try {
      val context = checkNotNull(appContext.reactContext)
      fun hasPermission() = context.checkSelfPermission(Manifest.permission.RECORD_AUDIO) ==
        PackageManager.PERMISSION_GRANTED
      if (!hasPermission()) throw SecurityException()
      if (run.cancelled || !foreground) return
      val recognizer = createDetector(context.assets)
      detector = recognizer
      if (run.cancelled || !foreground) return
      val minimum = AudioRecord.getMinBufferSize(16000, AudioFormat.CHANNEL_IN_MONO, AudioFormat.ENCODING_PCM_16BIT)
      check(minimum > 0)
      val recorder = AudioRecord(
        MediaRecorder.AudioSource.VOICE_RECOGNITION, 16000, AudioFormat.CHANNEL_IN_MONO,
        AudioFormat.ENCODING_PCM_16BIT, maxOf(minimum, 3200)
      )
      audio = recorder
      check(recorder.state == AudioRecord.STATE_INITIALIZED)
      if (run.cancelled || !foreground) return
      recorder.startRecording()
      check(recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING)
      emit(run, "listening")

      val pcm = ShortArray(320)
      val samples = FloatArray(pcm.size)
      while (!run.cancelled && foreground) {
        if (!hasPermission()) throw SecurityException()
        val count = recorder.read(pcm, 0, pcm.size, AudioRecord.READ_NON_BLOCKING)
        check(count >= 0)
        if (count == 0) {
          Thread.sleep(10)
          continue
        }
        for (i in 0 until count) samples[i] = pcm[i] / 32768f
        if (recognizer.accept(if (count == samples.size) samples else samples.copyOf(count))) {
          detected = true
          break
        }
      }
    } catch (_: SecurityException) {
      failure = "permission"
    } catch (_: Exception) {
      failure = "runtime"
    } catch (_: LinkageError) {
      failure = "runtime"
    } finally {
      audio?.let { recorder ->
        runCatching { if (recorder.recordingState == AudioRecord.RECORDSTATE_RECORDING) recorder.stop() }
        run.releaseFailed = runCatching { recorder.release() }.isFailure
      }
      // Shut down the recognizer only after releasing the microphone.
      runCatching { detector?.close() }.onFailure { failure = failure ?: "runtime" }
      synchronized(lock) { if (current === run && !run.releaseFailed) current = null }
      if (!run.cancelled && foreground) {
        val error = if (run.releaseFailed) "release" else failure
        if (error != null) emit(run, "error", error)
        else if (detected) emit(run, "wake")
      }
    }
  }
}
