package cn.furzl.app;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** 页面脚本的返回值仍视为不可信。跨进程只传递明确允许的课表字段。 */
final class ScheduleDraft {
    private static int integer(Object value, int min, int max) throws JSONException {
        if (!(value instanceof Integer) || (int) value < min || (int) value > max) {
            throw new JSONException("range");
        }
        return (int) value;
    }

    private static String text(JSONObject row, String key, int max) throws JSONException {
        Object raw = row.get(key);
        if (!(raw instanceof String) || ((String) raw).length() > max) throw new JSONException("text");
        return ((String) raw).trim();
    }

    static String sanitize(JSONObject input) throws JSONException {
        JSONArray rows = input.getJSONArray("slots");
        if (rows.length() < 1 || rows.length() > 500) throw new JSONException("count");
        JSONArray slots = new JSONArray();
        for (int i = 0; i < rows.length(); i++) {
            JSONObject row = rows.getJSONObject(i);
            JSONObject slot = new JSONObject();
            String name = text(row, "name", 255);
            if (name.isEmpty()) throw new JSONException("name");
            slot.put("kind", "course");
            slot.put("name", name);
            slot.put("location", text(row, "location", 255));
            slot.put("campus", row.isNull("campus") ? JSONObject.NULL : text(row, "campus", 128));
            slot.put("weekday", integer(row.get("weekday"), 0, 6));
            int start = integer(row.get("lesson_start"), 1, 24);
            slot.put("lesson_start", start);
            slot.put("lesson_end", integer(row.get("lesson_end"), start, 24));
            JSONArray values = row.getJSONArray("weeks");
            if (values.length() < 1 || values.length() > 53) throw new JSONException("weeks");
            JSONArray weeks = new JSONArray();
            for (int w = 0; w < values.length(); w++) weeks.put(integer(values.get(w), 1, 53));
            slot.put("weeks", weeks);
            slots.put(slot);
        }
        String term = text(input, "term", 32);
        if (!term.matches("(20[0-9]{2}–20[0-9]{2} 第[一二三]学期)?")) throw new JSONException("term");
        return new JSONObject().put("term", term).put("slots", slots).toString();
    }

    private ScheduleDraft() {}
}
