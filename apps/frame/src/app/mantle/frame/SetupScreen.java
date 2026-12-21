package app.mantle.frame;

import android.content.Context;
import android.content.res.ColorStateList;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.text.InputType;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.View;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.FrameLayout;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.Switch;
import android.widget.TextView;

/**
 * "Connect this frame": the native first screen. It collects the address and the self-hosted switch, then
 * reports Continue or Back. MainActivity checks the server and saves it. Shown on first launch, and over the
 * dashboard when the owner asks for another server.
 */
final class SetupScreen extends ScrollView {
  interface Listener {
    void onConnect(String address, boolean selfHosted);

    void onCancel();
  }

  // Palette from design/DESIGN.md: Limestone Linen ground, Warm Vellum fields, Charcoal Hearth ink, and
  // Kiln Terracotta for the one primary action.
  private static final int LINEN = 0xFFF2EDE3;
  private static final int VELLUM = 0xFFFAF8F3;
  private static final int HEARTH = 0xFFF5F1E8;
  private static final int INK = 0xFF1E1B18;
  private static final int WALNUT = 0xFF4A443D;
  private static final int SLATE = 0xFF635B51;
  private static final int STONE = 0xFFD6CEC0;
  private static final int TERRACOTTA = 0xFFAB4929;
  private static final int CLAY = 0xFF8B381D;
  private static final int WASH = 0xFFF6E5DD;
  private static final int VELLUM_INK = 0xFFF7F4EC;
  private static final int BRICK = 0xFFC43B34;

  private final Listener listener;
  private final EditText address;
  private final Switch selfHosted;
  private final TextView status;
  private final Button connect;
  private final Button cancel;
  private boolean checking;
  private boolean canCancel;

  SetupScreen(Context context, Listener listener) {
    super(context);
    this.listener = listener;
    setBackgroundColor(LINEN);
    setFillViewport(true);

    LinearLayout form = new LinearLayout(context);
    form.setOrientation(LinearLayout.VERTICAL);
    form.setPadding(dp(24), dp(56), dp(24), dp(56));
    int width = Math.min(dp(480), getResources().getDisplayMetrics().widthPixels);
    addView(form, new FrameLayout.LayoutParams(width, FrameLayout.LayoutParams.WRAP_CONTENT, Gravity.CENTER_HORIZONTAL));

    ImageView mark = new ImageView(context);
    mark.setImageResource(R.drawable.mantle_monogram);
    mark.setContentDescription("mantle");
    form.addView(mark, new LinearLayout.LayoutParams(dp(96), dp(56)));

    TextView title = text(context, "Connect this frame", 30, INK);
    title.setTypeface(Typeface.DEFAULT_BOLD);
    form.addView(title, row(28));

    form.addView(text(context, "Enter the address of your mantle server. This frame then shows a pairing code to "
        + "approve from a phone you are signed in on.", 17, WALNUT), row(8));

    form.addView(text(context, "Server address", 14, SLATE), row(28));

    address = new EditText(context);
    address.setHint("https://");
    address.setSingleLine(true);
    address.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_VARIATION_URI);
    address.setImeOptions(EditorInfo.IME_ACTION_GO);
    address.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
    address.setTextColor(INK);
    address.setHintTextColor(SLATE);
    address.setPadding(dp(16), dp(14), dp(16), dp(14));
    address.setMinimumHeight(dp(56));
    address.setBackground(rounded(VELLUM, STONE, 1));
    address.setOnFocusChangeListener((view, focused) ->
        address.setBackground(focused ? rounded(VELLUM, TERRACOTTA, 2) : rounded(VELLUM, STONE, 1)));
    address.setOnEditorActionListener((view, actionId, event) -> {
      if (actionId != EditorInfo.IME_ACTION_GO) return false;
      onContinue();
      return true;
    });
    form.addView(address, row(8));

    selfHosted = new Switch(context);
    selfHosted.setText("Self-hosted on my network");
    selfHosted.setTextColor(INK);
    selfHosted.setTextSize(TypedValue.COMPLEX_UNIT_SP, 17);
    int[][] states = {{android.R.attr.state_checked}, {}};
    selfHosted.setThumbTintList(new ColorStateList(states, new int[] {TERRACOTTA, WALNUT}));
    selfHosted.setTrackTintList(new ColorStateList(states, new int[] {WASH, STONE}));
    form.addView(selfHosted, row(16));

    form.addView(text(context, "For a server on your own network with no https. Only local addresses are accepted: "
        + "localhost, 10.0.2.2, or a private 10.x.x.x or 192.168.x.x address.", 14, SLATE), row(4));

    status = text(context, "", 15, BRICK);
    status.setVisibility(View.GONE);
    form.addView(status, row(16));

    connect = button("Continue", TERRACOTTA, CLAY, VELLUM_INK, 0);
    connect.setOnClickListener(view -> onContinue());
    form.addView(connect, row(24));

    cancel = button("Back to dashboard", VELLUM, HEARTH, INK, STONE);
    cancel.setOnClickListener(view -> listener.onCancel());
    form.addView(cancel, row(12));
  }

  /** Shows the screen with the address to start from. canCancel offers the way back to the dashboard. */
  void show(String prefill, boolean canCancel) {
    this.canCancel = canCancel;
    address.setText(prefill);
    address.setSelection(prefill.length());
    selfHosted.setChecked(prefill.startsWith("http://"));
    cancel.setVisibility(canCancel ? View.VISIBLE : View.GONE);
    update(false, null);
  }

  /** The address is being checked: the buttons wait and the status says so. */
  void setChecking() {
    update(true, "Checking the server...");
  }

  /** The address was refused or the server did not check out. The owner can edit it and try again. */
  void showError(String message) {
    update(false, message);
  }

  boolean isChecking() {
    return checking;
  }

  boolean canCancel() {
    return canCancel;
  }

  private void onContinue() {
    if (checking) return;
    listener.onConnect(address.getText().toString(), selfHosted.isChecked());
  }

  private void update(boolean busy, String message) {
    checking = busy;
    connect.setEnabled(!busy);
    connect.setAlpha(busy ? 0.45f : 1f);
    cancel.setEnabled(!busy);
    cancel.setAlpha(busy ? 0.45f : 1f);
    boolean hasMessage = message != null && !message.isEmpty();
    status.setText(hasMessage ? message : "");
    status.setTextColor(busy ? WALNUT : BRICK);
    status.setVisibility(hasMessage ? View.VISIBLE : View.GONE);
  }

  private TextView text(Context context, String value, int sp, int color) {
    TextView view = new TextView(context);
    view.setText(value);
    view.setTextSize(TypedValue.COMPLEX_UNIT_SP, sp);
    view.setTextColor(color);
    return view;
  }

  private Button button(String label, int fill, int pressed, int ink, int stroke) {
    Button button = new Button(getContext());
    button.setText(label);
    button.setAllCaps(false);
    button.setTextSize(TypedValue.COMPLEX_UNIT_SP, 18);
    button.setTextColor(ink);
    button.setMinimumHeight(dp(56));
    button.setStateListAnimator(null);
    StateListDrawable background = new StateListDrawable();
    background.addState(new int[] {android.R.attr.state_pressed}, rounded(pressed, stroke, 1));
    background.addState(new int[] {}, rounded(fill, stroke, 1));
    button.setBackground(background);
    return button;
  }

  private GradientDrawable rounded(int fill, int stroke, int strokeDp) {
    GradientDrawable shape = new GradientDrawable();
    shape.setCornerRadius(dp(14));
    shape.setColor(fill);
    if (stroke != 0) shape.setStroke(dp(strokeDp), stroke);
    return shape;
  }

  private LinearLayout.LayoutParams row(int topDp) {
    LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(
        LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
    params.topMargin = dp(topDp);
    return params;
  }

  private int dp(int value) {
    return Math.round(TypedValue.applyDimension(TypedValue.COMPLEX_UNIT_DIP, value, getResources().getDisplayMetrics()));
  }
}
