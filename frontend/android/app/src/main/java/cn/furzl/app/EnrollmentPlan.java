package cn.furzl.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 两个进程之间只传固定字段。教学班动作标识和校方身份不离开原生窗口。 */
final class EnrollmentPlan {
    final String id, route, term, payload;
    final boolean syncOnly, center;
    JSONObject selection;
    final List<JSONObject> courses = new ArrayList<>();
    final Set<String> codes = new LinkedHashSet<>();
    final Map<String, JSONObject> results = new LinkedHashMap<>();
    final Set<String> locked = new LinkedHashSet<>();
    JSONObject target;

    private static String required(JSONObject source, String field) throws JSONException {
        if (!(source.get(field) instanceof String)) throw new JSONException(field);
        String value = source.getString(field);
        if (value.isEmpty() || value.length() > 100 || !value.equals(value.trim())
            || value.matches("(?s).*[\\p{Cntrl}\\p{Cf}].*")) throw new JSONException(field);
        return value;
    }

    static String text(JSONObject source, String field) {
        Object value = source.opt(field);
        if (!(value instanceof String)) return "";
        String str = ((String) value).replaceAll("[\\p{Cntrl}\\p{Cf}]", " ").trim();
        return str.substring(0, Math.min(250, str.length()));
    }

    static String key(JSONObject course) {
        return course.optString("code") + "\n" + course.optString("group");
    }

    EnrollmentPlan(JSONObject input) throws JSONException {
        route = required(input, "route");
        term = required(input, "term");
        id = required(input, "id");
        center = Boolean.TRUE.equals(input.opt("center"));
        if (input.has("center") && !(input.get("center") instanceof Boolean)) throw new JSONException("center");
        if (ScheduleOrigins.entry(route) == null || !(term.matches("20[0-9]{2}-[123]") || (center && "current".equals(term))) || !id.matches("[0-9a-f]{32}")) {
            throw new JSONException("invalid");
        }
        JSONArray selection = input.getJSONArray("courses");
        if (input.has("syncOnly") && !(input.get("syncOnly") instanceof Boolean)) throw new JSONException("syncOnly");
        syncOnly = input.optBoolean("syncOnly");
        if (center && (syncOnly || input.has("target"))) throw new JSONException("mode");
        if (syncOnly || center ? selection.length() != 0 : selection.length() < 1 || selection.length() > 60) throw new JSONException("limit");
        JSONObject pick = input.optJSONObject("target");
        Set<String> seen = new LinkedHashSet<>();
        JSONArray rows = new JSONArray();
        for (int i = 0; i < selection.length(); i++) {
            JSONObject from = selection.getJSONObject(i);
            String code = required(from, "code");
            String group = required(from, "group");
            JSONObject course = new JSONObject().put("code", code).put("group", group);
            if (!seen.add(key(course))) throw new JSONException("duplicate");
            if (from.optBoolean("checkOnly")) {
                course.put("checkOnly", true);
                locked.add(key(course));
            }
            for (String field : new String[]{"name", "teacher", "time", "location", "campus"}) {
                course.put(field, text(from, field));
            }
            if (pick != null && code.equals(pick.opt("code")) && group.equals(pick.opt("group"))) target = course;
            courses.add(course);
            rows.put(course);
            codes.add(code);
        }
        if (input.has("target") && target == null) throw new JSONException("target");
        JSONObject request = new JSONObject().put("id", id).put("term", term).put("route", route).put("courses", rows);
        if (syncOnly) request.put("syncOnly", true);
        if (center) request.put("center", true);
        if (target != null) request.put("target", target);
        payload = request.toString();
        if (payload.length() > 128 * 1024) throw new JSONException("size");
    }

    // 一旦触发，只允许继续查询学校记录。旧页面重绘、空结果、断网都不能解锁本次会话。
    void markSent(JSONObject course) throws JSONException {
        locked.add(key(course));
        record(course, null);
    }

    String record(JSONObject course, JSONObject source) throws JSONException {
        String key = key(course);
        String state = source == null ? "" : text(source, "state");
        String status = "checked", reason = state;
        boolean lock = locked.contains(key);
        if ("待筛选".equals(state)) {
            status = "pending";
            reason = "已申请 · 待筛选";
            locked.add(key);
        } else if ("已选".equals(state)) {
            locked.add(key);
        } else if ("学校未受理".equals(state)) {
            status = "rejected";
            locked.add(key);
        } else if (lock || "结果待核对".equals(state)) {
            status = "uncertain";
            reason = "结果待核对，请先查学校记录，勿重复申请";
            locked.add(key);
        } else if (source == null) {
            status = "unknown";
            reason = "未找到唯一班次，请在学校核对";
        }
        JSONObject result = new JSONObject().put("code", course.getString("code")).put("group", course.getString("group"))
            .put("status", status).put("reason", reason);
        if (source != null) {
            JSONObject row = new JSONObject().put("action", "").put("id", "");
            for (String field : new String[]{"code", "group", "course", "teacher", "time", "location", "campus",
                                              "capacity", "taken", "places", "state"}) {
                row.put(field, text(source, field));
            }
            row.put("combinedTime", source.optBoolean("combinedTime"));
            row.put("firstRound", source.optBoolean("firstRound"));
            row.put("canApply", !locked.contains(key) && source.optBoolean("canApply"));
            result.put("row", row);
        }
        results.put(key, result);
        return reason;
    }

    // 校方页面不可信。只转发本学期已选区的固定展示字段，禁止页面带入动作或身份标识。
    static JSONObject cleanSelection(String term, JSONObject source) throws JSONException {
        if (source == null) return null;
        String identity = required(source, "identity");
        if ("current".equals(term)) term = required(source, "term");
        if (!term.matches("20[0-9]{2}-[123]") || !term.equals(source.get("term")) || !("verified".equals(identity) || "missing".equals(identity))
                || !(source.get("complete") instanceof Boolean) || !(source.get("firstRound") instanceof Boolean)) {
            throw new JSONException("selection");
        }
        JSONArray rows = source.getJSONArray("rows");
        if (rows.length() > 60) throw new JSONException("limit");
        JSONArray clean = new JSONArray();
        Set<String> seen = new LinkedHashSet<>();
        int year = Integer.parseInt(term.substring(0, 4));
        String prefix = "(" + year + "-" + (year + 1) + term.substring(4) + ")-";
        for (int i = 0; i < rows.length(); ++i) {
            JSONObject row = rows.getJSONObject(i);
            String code = required(row, "code"), group = required(row, "group");
            String start = prefix + code + "-";
            if (!group.startsWith(start) || !group.substring(start.length()).matches("(?:\\d{2}[A-Z]?|\\d{4})")
                    || !seen.add(group)) throw new JSONException("group");
            String state = required(row, "state");
            if (!state.matches("已选|待筛选|未选上|待核对")) throw new JSONException("state");
            JSONObject result = new JSONObject().put("code", code).put("group", group).put("state", state);
            for (String field : new String[]{"course", "teacher", "time", "location", "credits", "capacity", "taken"}) {
                if (!(row.get(field) instanceof String)) throw new JSONException(field);
                String value = row.getString(field).replaceAll("[\\p{Cntrl}\\p{Cf}]", " ").trim();
                if (value.length() > (("time".equals(field) || "location".equals(field)) ? 500 : 250)
                        || ("course".equals(field) && value.isEmpty())
                        || ("credits".equals(field) && !value.matches("(?:\\d+(?:\\.\\d+)?)?"))
                        || (("capacity".equals(field) || "taken".equals(field)) && !value.matches("\\d*"))) {
                    throw new JSONException(field);
                }
                result.put(field, value);
            }
            clean.put(result);
        }
        JSONObject snapshot = new JSONObject().put("term", term).put("identity", identity).put("rows", clean)
            .put("firstRound", source.getBoolean("firstRound")).put("complete", source.getBoolean("complete"));
        if (snapshot.toString().length() > 128 * 1024) throw new JSONException("size");
        return snapshot;
    }

    String response() throws JSONException {
        JSONObject result = new JSONObject().put("id", id).put("term", term)
            .put("results", new JSONArray(results.values()));
        if (syncOnly || selection != null) result.put("selection", selection == null ? JSONObject.NULL : selection);
        String json = result.toString();
        if (json.length() > 176 * 1024) throw new JSONException("size");
        return json;
    }
}
