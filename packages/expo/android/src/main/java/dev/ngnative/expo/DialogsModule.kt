package dev.ngnative.expo

import android.app.Dialog
import android.content.Context
import android.content.DialogInterface
import android.view.ViewGroup
import android.view.WindowManager
import android.view.inputmethod.EditorInfo
import android.widget.EditText
import android.widget.FrameLayout
import expo.modules.kotlin.Promise
import expo.modules.kotlin.functions.Queues
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

/**
 * A prompt for `Dialogs.ask()` on Android, which React Native's `Alert.prompt` does not cover: the
 * platform's alert dialog with one line of text, a confirm and a cancel button. AppCompat's dialog
 * where the activity's theme is AppCompat's, as React Native's own alert chooses, and the
 * framework's otherwise.
 */
class DialogsModule : Module() {
  /** The prompt showing, if any. On the main thread only. */
  private var showing: Dialog? = null

  override fun definition() = ModuleDefinition {
    Name("NgNativeDialogs")

    AsyncFunction("prompt") { title: String, message: String?, value: String?, confirm: String, cancel: String, promise: Promise ->
      val activity = appContext.currentActivity
      if (activity == null || activity.isFinishing) {
        promise.resolve(null)
      } else {
        show(activity, title, message, value, confirm, cancel, promise)
      }
    }.runOnQueue(Queues.MAIN)

    // A reload makes a new module: the old one's prompt goes with it, answered as a cancel.
    OnDestroy {
      val dialog = showing ?: return@OnDestroy
      showing = null
      android.os.Handler(android.os.Looper.getMainLooper()).post { dialog.dismiss() }
    }
  }

  private fun show(
    activity: Context,
    title: String,
    message: String?,
    value: String?,
    confirm: String,
    cancel: String,
    promise: Promise,
  ) {
    var settled = false
    val answer = { text: String? ->
      if (!settled) {
        settled = true
        promise.resolve(text)
      }
    }
    val field = EditText(activity).apply {
      isSingleLine = true
      imeOptions = EditorInfo.IME_ACTION_DONE
      setText(value ?: "")
      setSelection(text.length)
    }
    val inset = (24 * activity.resources.displayMetrics.density).toInt()
    val frame = FrameLayout(activity).apply {
      setPadding(inset, inset / 3, inset, 0)
      addView(field, FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.WRAP_CONTENT))
    }
    val onConfirm = DialogInterface.OnClickListener { _, _ -> answer(field.text.toString()) }
    val onCancel = DialogInterface.OnClickListener { _, _ -> answer(null) }

    val dialog: Dialog =
      if (isAppCompatTheme(activity)) {
        androidx.appcompat.app.AlertDialog.Builder(activity)
          .setTitle(title)
          .apply { if (message != null) setMessage(message) }
          .setView(frame)
          .setPositiveButton(confirm, onConfirm)
          .setNegativeButton(cancel, onCancel)
          .create()
      } else {
        android.app.AlertDialog.Builder(activity)
          .setTitle(title)
          .apply { if (message != null) setMessage(message) }
          .setView(frame)
          .setPositiveButton(confirm, onConfirm)
          .setNegativeButton(cancel, onCancel)
          .create()
      }
    // Back, a tap outside and a dismissal from code are all a cancel.
    dialog.setOnDismissListener {
      if (showing === dialog) showing = null
      answer(null)
    }
    field.setOnEditorActionListener { _, action, _ ->
      if (action != EditorInfo.IME_ACTION_DONE) return@setOnEditorActionListener false
      answer(field.text.toString())
      dialog.dismiss()
      true
    }
    dialog.window?.setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_STATE_ALWAYS_VISIBLE)
    showing = dialog
    dialog.show()
    field.requestFocus()
  }

  /** Whether the activity's theme is AppCompat's, which AppCompat's dialog needs: React Native's own check. */
  private fun isAppCompatTheme(context: Context): Boolean {
    val attributes = context.obtainStyledAttributes(androidx.appcompat.R.styleable.AppCompatTheme)
    val appCompat = attributes.hasValue(androidx.appcompat.R.styleable.AppCompatTheme_windowActionBar)
    attributes.recycle()
    return appCompat
  }
}
