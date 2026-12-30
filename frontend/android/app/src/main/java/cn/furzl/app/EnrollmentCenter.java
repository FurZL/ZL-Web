package cn.furzl.app;

import android.animation.ValueAnimator;
import android.content.res.ColorStateList;
import android.graphics.Color;
import android.graphics.drawable.RippleDrawable;
import android.text.Editable;
import android.text.InputFilter;
import android.text.InputType;
import android.text.TextWatcher;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.EditorInfo;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.HorizontalScrollView;
import android.widget.ImageView;
import android.widget.LinearLayout;
import android.widget.ProgressBar;
import android.widget.ScrollView;
import android.widget.TextView;
import androidx.appcompat.app.AlertDialog;
import androidx.annotation.RequiresApi;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** Native controls only. School content is displayed as text, never as HTML or executable commands. */
@RequiresApi(android.os.Build.VERSION_CODES.P)
@android.annotation.SuppressLint("ViewConstructor") // Created only by SchoolEnrollmentActivity with its command dispatcher.
final class EnrollmentCenter extends LinearLayout {
    interface Dispatch { void send(JSONObject command); }
    private final SchoolEnrollmentActivity screen;
    private final Dispatch dispatch;
    private final EnrollmentStyle ui;
    private final LinearLayout list, tabs, body, form, filterBar, summary;
    private final ScrollView scroll;
    private final HorizontalScrollView categories;
    private final EditText query, filter;
    private final TextView title, semester, warning, count, empty;
    private final Button search, switchList, toggleFilter;
    private final Set<String> displayed = new HashSet<>();
    private JSONObject view;
    private AlertDialog confirmation;
    private boolean mine;
    private String scope = "";
    int offset;
    private static final int PAGE_SIZE = 20;

    EnrollmentCenter(SchoolEnrollmentActivity screen, Dispatch dispatch) {
        super(screen);
        this.screen = screen;
        this.dispatch = dispatch;
        ui = new EnrollmentStyle(screen);
        setBackgroundColor(ui.paper);
        setClickable(true);
        scroll = new ScrollView(screen);
        scroll.setFillViewport(true);
        addView(scroll, new LayoutParams(-1, -1));
        body = new LinearLayout(screen);
        body.setOrientation(VERTICAL);
        body.setPadding(dp(14), dp(8), dp(14), dp(18));
        scroll.addView(body);

        LinearLayout banner = ui.block(body, true, 0);
        banner.setBackground(ui.sticker(ui.soft, ui.ink, ui.shadow, 19));
        banner.setPadding(dp(12), dp(12), dp(12), dp(14));
        ImageView book = new ImageView(screen);
        book.setImageResource(R.drawable.course_notebook);
        banner.addView(book, new LayoutParams(dp(44), dp(42)));
        LinearLayout headline = ui.block(banner, false, 0);
        ui.flex(headline);
        headline.setPadding(dp(9), 0, dp(4), 0);
        title = ui.label(headline, "读取课程中…", 17, true);
        semester = ui.label(headline, "", 12, false);
        switchList = ui.button(banner, "我的已选", false, v -> {
            if (view == null) return;
            mine = !mine;
            clearFilter();
            scroll.scrollTo(0, 0);
            send("list", "", null);
        });
        switchList.setEnabled(false);
        ui.enter(banner, 0);

        categories = new HorizontalScrollView(screen);
        categories.setHorizontalScrollBarEnabled(false);
        tabs = new LinearLayout(screen);
        categories.addView(tabs);
        body.addView(categories, new LayoutParams(-1, -2));
        form = ui.block(body, true, 6);
        query = input(form, "课名、课号或教师");
        query.setImeOptions(EditorInfo.IME_ACTION_SEARCH);
        query.setOnEditorActionListener((v, action, e) -> action == EditorInfo.IME_ACTION_SEARCH &&
            runSearch());
        search = ui.button(form, "查课", true, v -> runSearch());
        search.setEnabled(false);
        warning = ui.label(body, "", 13, false);
        warning.setBackground(ui.shape(ui.honey, 0, 12));
        warning.setTextColor(ui.ink);
        warning.setPadding(dp(12), dp(8), dp(12), dp(8));
        LayoutParams note = new LayoutParams(-1, -2);
        note.topMargin = dp(10);
        warning.setLayoutParams(note);
        warning.setVisibility(GONE);

        summary = ui.block(body, true, 4);
        count = ui.label(summary, "", 14, true);
        ui.flex(count);
        filterBar = ui.block(body, true, 0);
        filter = input(filterBar, "筛选本页课程、教师或地点");
        filter.setImeOptions(EditorInfo.IME_ACTION_DONE);
        filterBar.setVisibility(GONE);
        toggleFilter = ui.button(summary, "筛选本页", false, v -> togglePageFilter());
        flat(toggleFilter, false);
        summary.setVisibility(GONE);
        list = ui.block(body, false, 2);
        empty = ui.label(body, "", 14, false);
        empty.setGravity(Gravity.CENTER);
        empty.setPadding(0, dp(20), 0, dp(20));
        empty.setLayoutParams(new LayoutParams(-1, -2));
        ui.pill(screen.findViewById(R.id.read_schedule), false);
    }

    private int dp(int n) { return ui.dp(n); }

    private EditText input(LinearLayout parent, String hint) {
        EditText field = new EditText(screen);
        field.setHint(hint);
        field.setContentDescription(hint);
        field.setHintTextColor(ui.sub);
        field.setTextColor(ui.ink);
        field.setTextSize(15);
        field.setSingleLine();
        field.setSaveEnabled(false);
        // 软键盘输入不一定产生 Activity 的按键事件。
        field.addTextChangedListener(new TextWatcher() {
            @Override public void beforeTextChanged(CharSequence s, int start, int n, int after) {}
            @Override public void onTextChanged(CharSequence s, int start, int before, int n) {}
            @Override public void afterTextChanged(Editable s) {
                if (field.hasFocus()) screen.recordInput();
                if (field == filter) applyFilter();
            }
        });
        field.setInputType(InputType.TYPE_CLASS_TEXT);
        field.setFilters(new InputFilter[]{new InputFilter.LengthFilter(100)});
        field.setPadding(dp(12), dp(9), dp(10), dp(9));
        field.setMinHeight(dp(48));
        field.setBackground(ui.shape(Color.WHITE, ui.line, 14));
        field.setOnFocusChangeListener((v, focus) ->
            field.setBackground(ui.shape(Color.WHITE, focus ? ui.green : ui.line, 14)));
        LayoutParams p = new LayoutParams(0, -2, 1);
        if (parent == form) p.rightMargin = dp(9);
        parent.addView(field, p);
        return field;
    }

    private void flat(Button b, boolean selected) {
        b.setSelected(selected);
        b.setTextColor(selected ? ui.ink : ui.green);
        b.setTextSize(13);
        b.setBackground(new RippleDrawable(ColorStateList.valueOf(ui.soft),
            ui.shape(selected ? ui.soft : ui.paper, selected ? ui.mint : 0, 14), null));
        b.setPadding(dp(11), dp(6), dp(11), dp(6));
    }

    private void togglePageFilter() {
        if (filterBar.getVisibility() == VISIBLE) {
            clearFilter();
            return;
        }
        filterBar.setVisibility(VISIBLE);
        toggleFilter.setText("清除筛选");
        ui.enter(filterBar, 0);
        filter.requestFocus();
    }

    private void clearFilter() {
        if (filter.hasFocus() || query.hasFocus()) {
            screen.getSystemService(InputMethodManager.class).hideSoftInputFromWindow(getWindowToken(), 0);
            clearFocus();
        }
        filter.setText("");
        filterBar.setVisibility(GONE);
        toggleFilter.setText("筛选本页");
    }

    private boolean runSearch() {
        if (mine || !search.isEnabled()) return false;
        resetList();
        send("search", view.optString("search"), null);
        return true;
    }

    private void resetList() {
        offset = 0;
        clearFilter();
        scroll.scrollTo(0, 0);
    }

    private void applyFilter() {
        String needle = filter.getText().toString().trim().toLowerCase(Locale.ROOT);
        int shown = 0, cards = 0;
        for (int i = 0; i < list.getChildCount(); i++) {
            View box = list.getChildAt(i);
            if (!(box.getTag() instanceof String)) continue;
            cards++;
            boolean match = ((String) box.getTag()).contains(needle);
            box.setVisibility(match ? VISIBLE : GONE);
            if (match) shown++;
        }
        if (cards > 0) {
            empty.setText("本页没有匹配项，试试清除筛选。");
            empty.setVisibility(shown == 0 ? VISIBLE : GONE);
        }
    }

    private void send(String op, String id, JSONObject record) {
        // 无障碍点击可能跳过触摸分发，后台观察不走这个入口。
        screen.recordInput();
        try {
            JSONObject cmd = new JSONObject().put("op", op).put("id", id);
            if ("search".equals(op)) cmd.put("query", query.getText().toString().trim());
            if (record != null) cmd.put("term", view.getString("term")).put("round", view.getInt("round"))
                .put("code", record.getString("code")).put("group", record.getString("group"));
            dispatch.send(cmd);
        } catch (JSONException invalid) { dismiss(); }
    }

    void dismiss() {
        if (confirmation != null) confirmation.dismiss();
        confirmation = null;
    }

    private String fields(JSONObject row, String... keys) {
        StringBuilder line = new StringBuilder();
        for (String k : keys) {
            String field = EnrollmentPlan.text(row, k);
            if (!field.isEmpty()) {
                if (line.length() > 0) line.append(" · ");
                line.append(field);
            }
        }
        return line.toString();
    }

    private void confirm(JSONObject record, String id, boolean drop) {
        dismiss();
        if (BuildConfig.ENROLLMENT_READ_ONLY) return;
        String summary = fields(record, "course", "group") + "\n" + fields(record, "teacher", "time", "location");
        String warning = drop ? "退选后名额可能无法恢复。" : view.optBoolean("firstRound")
            ? "第一轮超容量仍可申请，最终以学校筛选为准。" : "提交后以学校受理结果为准。";
        confirmation = new AlertDialog.Builder(screen).setTitle(drop ? "确认退选此班？" : "确认申请此班？")
            .setMessage(fields(view, "term", "accountHint") + "\n" + summary + "\n\n" + warning)
            .setNegativeButton("取消", null)
            .setPositiveButton(drop ? "确认退选" : "确认申请", (d, which) ->
                send(drop ? "withdraw" : "enroll", id, record)).create();
        if (confirmation.getWindow() != null) {
            confirmation.getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
            confirmation.getWindow().setBackgroundDrawable(ui.shape(Color.WHITE, ui.ink, 22));
        }
        confirmation.show();
        Button submit = confirmation.getButton(AlertDialog.BUTTON_POSITIVE);
        ui.pill(submit, !drop);
        if (drop) submit.setTextColor(ui.danger);
        confirmation.getButton(AlertDialog.BUTTON_NEGATIVE).setTextColor(ui.sub);
        confirmation.getButton(AlertDialog.BUTTON_POSITIVE).setFilterTouchesWhenObscured(true);
    }

    private void card(JSONObject row, JSONArray withdrawals, int index, Set<String> now) throws JSONException {
        String code = EnrollmentPlan.text(row, "code");
        String group = EnrollmentPlan.text(row, "group");
        String course = EnrollmentPlan.text(row, "course");
        String state = EnrollmentPlan.text(row, "state");
        String action = row.optString("action");
        String id = row.optString("id");
        boolean expand = !mine && "expand".equals(action);
        String key = (mine ? "mine" : "course") + "|" + code + "|" + group + "|" + course;
        now.add(key);
        LinearLayout box = ui.block(list, false, 0);
        box.setBackground(ui.shape(Color.WHITE, ui.line, 17));
        box.setPadding(dp(13), dp(9), dp(12), dp(11));
        ((LayoutParams) box.getLayoutParams()).bottomMargin = dp(9);
        box.setTag(fields(row, "course", "code", "group", "teacher", "time", "location", "campus", "state")
            .toLowerCase(Locale.ROOT));
        LinearLayout heading = ui.block(box, true, 0);
        LinearLayout name = ui.block(heading, false, 0);
        ui.flex(name);
        name.setPadding(0, 0, dp(6), 0);
        TextView subject = ui.label(name, course.isEmpty() ? group : course, 16, true);
        String number = group.isEmpty() ? code : group.contains(code) ? group : fields(row, "code", "group");
        if (!number.isEmpty() && !number.equals(subject.getText().toString())) ui.label(name, number, 12, false);
        if (expand) {
            Button open = ui.button(heading, "展开教学班", false, v -> send("expand", id, null));
            flat(open, true);
        } else {
            if (!state.isEmpty()) {
                TextView badge = ui.label(heading, state, 12, true);
                badge.setMaxWidth(dp(112));
                ui.chip(badge, state.contains("满") || state.contains("超") || state.contains("筛选"));
                if (!state.equals("已选") && !state.equals("可选") && !state.contains("满") &&
                        !state.contains("超") && !state.contains("筛选")) {
                    badge.setBackground(ui.shape(ui.paper, 0, 10));
                    badge.setTextColor(ui.sub);
                }
                subject.setContentDescription(subject.getText() + " · " + state);
                badge.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
            }
            String teacher = fields(row, "teacher", "campus");
            String time = fields(row, "time", "location");
            if (!teacher.isEmpty()) ui.label(box, teacher, 14, false);
            if (!time.isEmpty()) ui.label(box, time, 13, false);
            LinearLayout bottom = ui.block(box, true, 6);
            LinearLayout seats = ui.block(bottom, false, 0);
            ui.flex(seats);
            if (!mine) capacity(seats, row, !displayed.contains(key));
            if (!BuildConfig.ENROLLMENT_READ_ONLY) {
                if (mine) {
                    for (int i = 0; i < withdrawals.length(); i++) {
                        JSONObject item = withdrawals.getJSONObject(i);
                        if (!EnrollmentPlan.key(item).equals(EnrollmentPlan.key(row))) continue;
                        Button drop = ui.button(bottom, "退选此班", false, v -> confirm(row, item.optString("id"), true));
                        drop.setTextColor(ui.danger);
                        break;
                    }
                } else if ("enroll".equals(action) && row.optBoolean("canApply") && view.optInt("round") > 0) {
                    ui.button(bottom, "申请此班", true, v -> confirm(row, id, false));
                }
            }
            if (bottom.getChildCount() == 1 && seats.getChildCount() == 0) bottom.setVisibility(GONE);
        }
        if (!displayed.contains(key)) ui.enter(box, index);
    }

    private void capacity(LinearLayout seats, JSONObject row, boolean animate) {
        String max = EnrollmentPlan.text(row, "capacity");
        String taken = EnrollmentPlan.text(row, "taken");
        String places = EnrollmentPlan.text(row, "places");
        if (max.isEmpty() && places.isEmpty()) return;
        String description = max.isEmpty() ? "剩余 " + places : "容量 " + max;
        if (!max.isEmpty() && !taken.isEmpty())
            description = (view.optBoolean("firstRound") ? taken + " 人申请" : "已选 " + taken) + " / " + description;
        ui.label(seats, description, 13, false);
        int limit = row.optInt("capacity", 0);
        int used = row.optInt("taken", -1);
        if (limit <= 0 || used < 0) return;
        ProgressBar bar = new ProgressBar(screen, null, android.R.attr.progressBarStyleHorizontal);
        bar.setImportantForAccessibility(IMPORTANT_FOR_ACCESSIBILITY_NO);
        bar.setProgressTintList(ColorStateList.valueOf(used >= limit ? ui.orange : ui.green));
        bar.setProgressBackgroundTintList(ColorStateList.valueOf(ui.soft));
        bar.setMax(limit);
        bar.setProgress(Math.min(limit, used), animate && ValueAnimator.areAnimatorsEnabled());
        LayoutParams params = new LayoutParams(-1, dp(9));
        params.rightMargin = dp(14);
        seats.addView(bar, params);
    }

    private void renderTabs(JSONArray items) throws JSONException {
        StringBuilder active = new StringBuilder();
        tabs.removeAllViews();
        for (int i = 0; i < items.length(); i++) {
            JSONObject c = items.getJSONObject(i);
            String label = EnrollmentPlan.text(c, "name");
            boolean selected = c.optBoolean("selected");
            if (selected) active.append(c.optString("id"));
            Button tab = ui.button(tabs, label, false, v -> {
                resetList();
                query.setText("");
                send("category", c.optString("id"), null);
            });
            flat(tab, selected);
        }
        categories.setVisibility(!mine && items.length() > 0 ? VISIBLE : GONE);
        String nextScope = fields(view, "term") + "|" + view.optInt("round") + "|" + active;
        if (!nextScope.equals(scope)) {
            displayed.clear();
            scope = nextScope;
            if (!mine) ui.enter(tabs, 0);
        }
    }

    void render(JSONObject next) throws JSONException {
        view = next;
        int round = view.optInt("round");
        String term = view.getString("term");
        title.setText(mine ? "我的已选" : round > 0 ? "第 " + round + " 轮选课" : "轮次待核实");
        semester.setText(term.matches("20[0-9]{2}-[123]") ? term.substring(0, 4) + " 学年 · 第 " + term.charAt(5) + " 学期" : term);
        switchList.setText(mine ? "返回选课" : "我的已选");
        switchList.setEnabled(true);
        renderTabs(view.getJSONArray("categories"));
        form.setVisibility(mine ? GONE : VISIBLE);
        search.setEnabled(!view.optString("search").isEmpty());
        search.setAlpha(search.isEnabled() ? 1f : .55f);
        query.setEnabled(search.isEnabled());

        JSONObject selection = view.optJSONObject("selection");
        JSONArray rows = mine ? (selection == null ? new JSONArray() : selection.getJSONArray("rows")) : view.getJSONArray("rows");
        String note = "";
        if (view.optString("accountHint").isEmpty()) note = "身份待核实，仅浏览。";
        if (mine && (selection == null || !selection.optBoolean("complete"))) note += "学校已选记录不完整，已暂停退选。";
        if (!mine && round == 1) note += "第一轮允许超容量申请，待筛选不代表已选上。";
        warning.setText(note);
        warning.setVisibility(note.isEmpty() ? GONE : VISIBLE);

        int total = view.getInt("total");
        offset = view.optInt("offset", offset);
        int courses = view.optInt("courseCount", -1);
        String amount = courses > 0 ? courses + " 门课程" : total + " 条记录";
        count.setText(mine ? rows.length() + " 个教学班" : "已加载 " + amount);
        summary.setVisibility(rows.length() > 0 ? VISIBLE : GONE);
        empty.setText(mine ? "当前未读取到已选班次。" : "empty".equals(view.optString("state")) ?
            "未查到匹配课程。" : "请选择分类或输入课号查课。");
        empty.setVisibility(rows.length() == 0 ? VISIBLE : GONE);
        list.removeAllViews();
        Set<String> now = new HashSet<>();
        JSONArray withdrawals = view.getJSONArray("withdrawals");
        for (int i = 0; i < rows.length(); i++) card(rows.getJSONObject(i), withdrawals, i, now);
        displayed.clear();
        displayed.addAll(now);
        applyFilter();
        if (mine) return;
        JSONArray pages = view.getJSONArray("pages");
        if (total > PAGE_SIZE) {
            LinearLayout bar = ui.block(list, true, 4);
            if (offset > 0) ui.button(bar, "前 20 条", false, v -> changeOffset(-PAGE_SIZE));
            TextView range = ui.label(bar, (offset + 1) + "–" + (offset + rows.length()) + " / " + total, 12, true);
            range.setGravity(Gravity.CENTER);
            ui.flex(range);
            if (offset + PAGE_SIZE < total) ui.button(bar, "后 20 条", false, v -> changeOffset(PAGE_SIZE));
        }
        for (int i = 0; i < pages.length(); i++) {
            JSONObject page = pages.getJSONObject(i);
            String name = EnrollmentPlan.text(page, "name");
            boolean append = name.matches("点此查看更多|加载更多|查看更多课程");
            if (append && offset + PAGE_SIZE < total) continue;
            Button more = ui.button(list, name, false, v -> {
                clearFilter();
                if (!append) offset = 0;
                send("page", page.optString("id"), null);
            });
            more.setLayoutParams(new LayoutParams(-1, -2));
        }
        if (view.optBoolean("atEnd") && courses > 0 && offset + PAGE_SIZE >= total) {
            TextView end = ui.label(list, "已加载全部 " + amount, 13, true);
            end.setTextColor(ui.green);
            end.setGravity(Gravity.CENTER);
            end.setLayoutParams(new LayoutParams(-1, -2));
        }
        if (rows.length() > 4) {
            Button up = ui.button(list, "回到顶部 ↑", false, v -> {
                if (ValueAnimator.areAnimatorsEnabled()) scroll.smoothScrollTo(0, 0);
                else scroll.scrollTo(0, 0);
            });
            flat(up, false);
            up.setLayoutParams(new LayoutParams(-1, -2));
        }
    }

    private void changeOffset(int delta) {
        clearFilter();
        offset += delta;
        scroll.scrollTo(0, 0);
        send("list", "", null);
    }
}
