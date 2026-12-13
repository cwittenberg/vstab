package app.vstab;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.Typeface;
import android.graphics.drawable.GradientDrawable;
import android.graphics.drawable.StateListDrawable;
import android.text.InputType;
import android.view.KeyEvent;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.RadioButton;
import android.widget.RadioGroup;
import android.widget.ScrollView;
import android.widget.TextView;

import org.json.JSONObject;
import java.util.function.Consumer;

/** One form for SSH setup; passwords are requested only when connecting. */
final class SshHostDialog {
    interface KeyPicker { void pick(Consumer<String> success, Consumer<String> failure); }

    private static final int INK = 0xffe8e8e8;
    private static final int SECONDARY = 0xffaaaaaa;
    private final Activity activity;
    private final KeyPicker picker;
    private final Consumer<JSONObject> submit;
    private final Runnable cancelled;
    private final AlertDialog dialog;
    private final EditText hostname, username, port, identity;
    private final RadioButton key, password;
    private final LinearLayout identitySection;
    private final Button choose;
    private final TextView error;
    private boolean completed, picking;

    SshHostDialog(Activity activity, KeyPicker picker, Consumer<JSONObject> submit, Runnable cancelled) {
        this.activity = activity; this.picker = picker; this.submit = submit; this.cancelled = cancelled;
        LinearLayout body = new LinearLayout(activity);
        body.setOrientation(LinearLayout.VERTICAL);
        body.setPadding(dp(24), dp(8), dp(24), dp(8));
        hostname = field(body, "Hostname or IP address", "example.org", "SSH hostname", InputType.TYPE_CLASS_TEXT);
        LinearLayout account = new LinearLayout(activity);
        account.setOrientation(LinearLayout.HORIZONTAL);
        body.addView(account, space(16));
        LinearLayout userColumn = new LinearLayout(activity); userColumn.setOrientation(LinearLayout.VERTICAL);
        LinearLayout portColumn = new LinearLayout(activity); portColumn.setOrientation(LinearLayout.VERTICAL);
        LinearLayout.LayoutParams userWidth = new LinearLayout.LayoutParams(0, -2, 1); userWidth.setMarginEnd(dp(16));
        account.addView(userColumn, userWidth);
        account.addView(portColumn, new LinearLayout.LayoutParams(dp(100), -2));
        username = field(userColumn, "Username", "developer", "SSH username", InputType.TYPE_CLASS_TEXT);
        port = field(portColumn, "Port", "22", "SSH port", InputType.TYPE_CLASS_NUMBER);
        port.setText("22");
        label(body, "Authentication", 16);
        RadioGroup authentication = new RadioGroup(activity);
        authentication.setOrientation(RadioGroup.HORIZONTAL);
        key = new RadioButton(activity); key.setId(View.generateViewId()); key.setText("Private key");
        password = new RadioButton(activity); password.setId(View.generateViewId()); password.setText("Password");
        for (RadioButton option : new RadioButton[]{key, password}) {
            option.setTextColor(INK); option.setTextSize(16); option.setMinHeight(dp(48));
            authentication.addView(option);
        }
        body.addView(authentication); key.setChecked(true);
        identitySection = new LinearLayout(activity); identitySection.setOrientation(LinearLayout.VERTICAL);
        body.addView(identitySection, space(12));
        identity = field(identitySection, "IdentityFile", "~/.ssh/id_ed25519", "SSH identity file", InputType.TYPE_CLASS_TEXT);
        choose = new Button(activity); choose.setText("Choose private key…"); choose.setAllCaps(false);
        choose.setTextSize(14); choose.setMinHeight(dp(48));
        choose.setTextColor(Color.rgb(117, 190, 255));
        choose.setBackgroundTintList(ColorStateList.valueOf(Color.TRANSPARENT));
        identitySection.addView(choose, new LinearLayout.LayoutParams(-2, -2));
        TextView keyHint = text("Choose a file on this device, or enter a key path in ~/.ssh. Imported keys also work in the local Linux terminal.", 14, SECONDARY);
        identitySection.addView(keyHint);
        TextView passwordHint = text("You’ll enter your password when connecting.", 14, SECONDARY);
        body.addView(passwordHint); passwordHint.setVisibility(View.GONE);
        error = text("", 14, Color.rgb(255, 160, 160)); error.setVisibility(View.GONE);
        error.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        body.addView(error, space(12));
        ScrollView scroll = new ScrollView(activity); scroll.setFillViewport(false);
        scroll.addView(body);
        dialog = new AlertDialog.Builder(activity).setTitle("Add SSH Host").setView(scroll)
                .setNegativeButton("Cancel", (ignored, which) -> cancel())
                .setPositiveButton("Add Host", null).create();
        dialog.setCanceledOnTouchOutside(false);
        dialog.setOnKeyListener((ignored, code, event) -> {
            if (code != KeyEvent.KEYCODE_ESCAPE) return false;
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) cancel();
            return true;
        });
        dialog.setOnDismissListener(ignored -> {
            if (!completed) { completed = true; cancelled.run(); }
        });
        authentication.setOnCheckedChangeListener((group, id) -> {
            identitySection.setVisibility(key.isChecked() ? View.VISIBLE : View.GONE);
            passwordHint.setVisibility(key.isChecked() ? View.GONE : View.VISIBLE);
            port.setImeOptions(key.isChecked() ? EditorInfo.IME_ACTION_NEXT : EditorInfo.IME_ACTION_DONE);
            showError(null);
        });
        enter(hostname, () -> username.requestFocus());
        enter(username, () -> { port.requestFocus(); port.selectAll(); });
        enter(port, () -> { if (key.isChecked()) identity.requestFocus(); else save(); });
        enter(identity, this::save); identity.setImeOptions(EditorInfo.IME_ACTION_DONE);
        choose.setOnClickListener(ignored -> chooseKey());
    }

    void show() {
        dialog.show();
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setOnClickListener(ignored -> save());
        if (dialog.getWindow() != null) {
            int available = activity.getResources().getDisplayMetrics().widthPixels - dp(32);
            dialog.getWindow().setLayout(Math.min(dp(580), available), -2);
            dialog.getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        }
        hostname.requestFocus();
    }

    void cancel() { dialog.cancel(); }
    boolean isShowing() { return dialog.isShowing(); }

    private void chooseKey() {
        if (completed || picking) return;
        picking = true; choose.setEnabled(false); choose.setText("Choosing private key…");
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(false); showError(null);
        try {
            picker.pick(path -> activity.runOnUiThread(() -> {
                if (!finishPicking()) return;
                identity.setText(path); identity.setError(null); identity.requestFocus();
                identity.setSelection(identity.length());
            }), message -> activity.runOnUiThread(() -> {
                if (!finishPicking()) return;
                showError(message);
                choose.requestFocus();
            }));
        } catch (RuntimeException failure) {
            finishPicking(); showError(failure.getMessage());
        }
    }

    private boolean finishPicking() {
        if (completed || !dialog.isShowing()) return false;
        picking = false; choose.setEnabled(true); choose.setText("Choose private key…");
        dialog.getButton(AlertDialog.BUTTON_POSITIVE).setEnabled(true);
        return true;
    }

    private void save() {
        if (completed || picking) return;
        for (EditText input : new EditText[]{hostname, username, port, identity}) input.setError(null);
        String hostValue = normalizeHost(value(hostname)), userValue = value(username), portValue = value(port), identityValue = value(identity);
        if (!validHost(hostValue)) { invalid(hostname, "Enter a hostname or IP address, for example example.org."); return; }
        if (!validUser(userValue)) { invalid(username, "Enter the username on the SSH server."); return; }
        if (!validPort(portValue)) { invalid(port, "Enter a port between 1 and 65535."); return; }
        if (key.isChecked() && !validIdentity(identityValue)) {
            invalid(identity, "Choose a private key or enter its IdentityFile path."); return;
        }
        try {
            JSONObject result = new JSONObject().put("command", command(hostValue, userValue, portValue, identityValue, key.isChecked()));
            submit.accept(result);
            completed = true; dialog.dismiss();
        } catch (org.json.JSONException impossible) { showError("The SSH host could not be added. Try again."); }
        catch (RuntimeException failure) { showError(failure.getMessage() == null ? "The SSH host could not be added. Try again." : failure.getMessage()); }
    }

    private void invalid(EditText field, String message) { field.setError(message); field.requestFocus(); }
    private void showError(String message) {
        error.setText(message == null ? "" : message);
        error.setVisibility(message == null || message.isEmpty() ? View.GONE : View.VISIBLE);
    }
    private static String value(EditText field) { return field.getText().toString().trim(); }
    private static String normalizeHost(String value) {
        return value != null && value.startsWith("[") && value.endsWith("]") ? value.substring(1, value.length() - 1) : value;
    }
    static boolean validHost(String value) { return value != null && value.length() > 0 && value.length() <= 255 && value.matches("[A-Za-z0-9_.:%-]+") && !value.startsWith("-"); }
    static boolean validUser(String value) { return value != null && !value.isEmpty() && !value.matches("(?s).*[\\s/@\\\\\\x00-\\x1f\\x7f].*"); }
    static boolean validPort(String value) {
        if (value == null || !value.matches("[0-9]{1,5}")) return false;
        int number = Integer.parseInt(value); return number > 0 && number <= 65535;
    }
    static boolean validIdentity(String value) { return value != null && !value.isEmpty() && !value.matches("(?s).*[\\x00-\\x1f\\x7f].*"); }
    static String command(String host, String user, String port, String identity, boolean useKey) {
        host = normalizeHost(host);
        if (!validHost(host) || !validUser(user) || !validPort(port) || (useKey && !validIdentity(identity)))
            throw new IllegalArgumentException("Enter a valid SSH hostname, username, port and private key.");
        String command = "ssh -p " + Integer.parseInt(port) + " -l " + quote(user);
        if (useKey) command += " -i " + quote(identity) + " -o IdentitiesOnly=yes";
        else command += " -o PreferredAuthentications=password";
        return command + " " + quote(host);
    }
    private static String quote(String value) { return "\"" + value.replace("\\", "\\\\").replace("\"", "\\\"") + "\""; }

    private void enter(EditText input, Runnable action) {
        input.setImeOptions(EditorInfo.IME_ACTION_NEXT);
        input.setOnKeyListener((view, code, event) -> {
            if (code != KeyEvent.KEYCODE_ENTER && code != KeyEvent.KEYCODE_NUMPAD_ENTER) return false;
            if (event.getAction() == KeyEvent.ACTION_UP && !event.isCanceled()) action.run();
            return true;
        });
        input.setOnEditorActionListener((view, actionId, event) -> {
            if (event != null || (actionId != EditorInfo.IME_ACTION_NEXT && actionId != EditorInfo.IME_ACTION_DONE)) return false;
            action.run(); return true;
        });
    }
    private EditText field(LinearLayout parent, String title, String hint, String description, int type) {
        label(parent, title, 0);
        EditText field = new EditText(activity); field.setId(View.generateViewId());
        field.setHint(hint); field.setContentDescription(description);
        field.setInputType(type | (type == InputType.TYPE_CLASS_TEXT ? InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS : 0));
        field.setSingleLine(true); field.setTextSize(16); field.setTextColor(INK); field.setHintTextColor(SECONDARY);
        field.setMinHeight(dp(48)); field.setPadding(dp(12), dp(8), dp(12), dp(8));
        field.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO);
        StateListDrawable background = new StateListDrawable();
        background.addState(new int[]{android.R.attr.state_focused}, outline(Color.rgb(117, 190, 255)));
        background.addState(new int[]{}, outline(Color.rgb(85, 85, 85))); field.setBackground(background);
        parent.addView(field, new LinearLayout.LayoutParams(-1, -2)); return field;
    }
    private void label(LinearLayout parent, String value, int top) {
        TextView label = text(value, 14, INK); label.setTypeface(null, Typeface.BOLD);
        label.setPadding(0, 0, 0, dp(4)); parent.addView(label, space(top));
    }
    private TextView text(String value, int size, int color) {
        TextView text = new TextView(activity); text.setText(value); text.setTextSize(size); text.setTextColor(color); return text;
    }
    private LinearLayout.LayoutParams space(int top) {
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2); params.topMargin = dp(top); return params;
    }
    private GradientDrawable outline(int border) {
        GradientDrawable outline = new GradientDrawable(); outline.setColor(Color.rgb(37, 37, 38));
        outline.setCornerRadius(dp(6)); outline.setStroke(dp(1), border); return outline;
    }
    private int dp(int value) { return Math.round(value * activity.getResources().getDisplayMetrics().density); }
}
